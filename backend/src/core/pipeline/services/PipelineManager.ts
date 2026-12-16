import { Types } from 'mongoose';
import { GraphManager } from '../../../modules/experiments/services/GraphManager';
import { buildGraphPaths } from '../../../modules/experiments/utils/buildGraphPaths';
import { PipelineModel } from '../models/PipelineModel';
import { PipelineStatus } from '../enums';
import { Pipeline } from '../classes/Pipeline';
import { WorkflowManager } from '../../workflow/services/WorkflowManager';
import { WorkflowType } from '../../workflow/enums';
import { Transitions } from '../../workflow/services/WorkflowManager.types.';
import { ChangePipelineStatusInput } from '../classes/ChangePipelineStatusInput';
import { stringIdsToObjectIds, stringIdToObjectId } from '../../../utils';
import { ComputationQueue } from '../../../modules/computations/classes/ComputationQueue';
import { config } from '../../../config/config';

export const PIPELINE_STATUS_LOG_MESSAGES: Record<PipelineStatus, string> = {
  [PipelineStatus.idle]: 'Перехід у стан очікування',
  [PipelineStatus.queued]: 'Перехід у чергу',
  [PipelineStatus.running]: 'Початок обчислення',
  [PipelineStatus.completed]: 'Обчислення завершено',
};

/** Progress a pipeline has on entering a status; written in the same update as the status. */
const PIPELINE_STATUS_PROGRESS: Record<PipelineStatus, number> = {
  [PipelineStatus.idle]: 0,
  [PipelineStatus.queued]: 0,
  [PipelineStatus.running]: 0,
  [PipelineStatus.completed]: 100,
};

export class PipelineManager {
  private readonly graphManager = new GraphManager();
  private readonly workflowManager = new WorkflowManager();

  async generatePipelinesFromGraphStructure(
    experimentId: Types.ObjectId | string
  ): Promise<Pipeline[]> {
    const graphStructure = await this.graphManager.getByExperimentId(experimentId);
    const queues = graphStructure.settings?.queues ?? [];

    const paths = buildGraphPaths(graphStructure.nodes);

    const results = await Promise.all(
      queues.map((queue) =>
        PipelineModel.create(
          paths.map((path) => {
            const pipeline: Partial<Pipeline> = {
              graphStructureId: graphStructure._id,
              queue,
              pathNodeIds: stringIdsToObjectIds(path),
              experimentId: stringIdToObjectId(experimentId),
            };
            return pipeline;
          })
        )
      )
    );
    const pipelines = results.flat();

    await Promise.all(
      pipelines.map((pipeline) =>
        this.workflowManager.ensureWorkflow({
          instanceId: pipeline._id,
          type: WorkflowType.PIPELINE,
        })
      )
    );

    const autoQueuedPipelines = pipelines.filter((pipeline) =>
      this.shouldAutoQueueGeneratedPipeline(pipeline.queue, queues)
    );
    if (autoQueuedPipelines.length > 0) {
      await Promise.all(
        autoQueuedPipelines.map((pipeline) =>
          this.changeStatus({
            pipelineId: pipeline._id,
            status: PipelineStatus.queued,
          })
        )
      );
    }

    return pipelines;
  }

  private shouldAutoQueueGeneratedPipeline(queue: ComputationQueue, configuredQueues: string[]) {
    if (queue === ComputationQueue.cloud) {
      return config.computations.cloudWorkerEnabled || config.computations.localWorkerEnabled;
    }

    return queue === ComputationQueue.local && !configuredQueues.includes(ComputationQueue.cloud);
  }

  private readonly transitions: Transitions<PipelineStatus> = [
    {
      from: PipelineStatus.idle,
      to: PipelineStatus.queued,
      // Scoped to the last execution: once a newer claim raised the fence, this reset is stale.
      sideEffect: async ({ instanceId, executionId }) => {
        await PipelineModel.updateOne(
          { _id: instanceId, executionId: executionId ?? null },
          {
            $set: {
              statusMessage: 'В черзі',
              priority: 0,
            },
            $unset: { machineInfo: '', cloudJobId: '' },
          }
        ).exec();
      },
    },
    {
      // Pausing an experiment takes its queued runs out of the queue.
      from: PipelineStatus.queued,
      to: PipelineStatus.idle,
      sideEffect: async ({ instanceId, executionId }) => {
        await PipelineModel.updateOne(
          { _id: instanceId, executionId: executionId ?? null },
          { $unset: { machineInfo: '', cloudJobId: '', statusMessage: '' } }
        ).exec();
      },
    },
    {
      from: PipelineStatus.queued,
      to: PipelineStatus.running,
      sideEffect: async ({ instanceId, executionId }) => {
        await PipelineModel.updateOne(
          { _id: instanceId, executionId: executionId ?? null },
          { $set: { statusMessage: 'Обчислення' } }
        ).exec();
      },
    },
    {
      from: PipelineStatus.running,
      to: PipelineStatus.completed,
      sideEffect: async ({ instanceId, executionId }) => {
        await PipelineModel.updateOne(
          { _id: instanceId, executionId: executionId ?? null },
          { $set: { statusMessage: 'Завершено' } }
        ).exec();
      },
    },
    {
      from: PipelineStatus.running,
      to: PipelineStatus.idle,
      // Cleanup of the execution that stopped; a later execution's state is left alone.
      // cloudJobId stays until the run is queued again, so Stop/Pause can cancel that job.
      sideEffect: async ({ instanceId, executionId }) => {
        await PipelineModel.updateOne(
          { _id: instanceId, executionId: executionId ?? null },
          { $unset: { machineInfo: '', statusMessage: '' } }
        ).exec();
      },
    },
  ];

  /**
   * Moves the pipeline to `status` on its workflow: status, progress and the history entry are one
   * update. Returns false when the pipeline is already in `status`; nothing is written then.
   */
  async changeStatus(
    { pipelineId, status, message }: ChangePipelineStatusInput,
    fields?: Record<string, unknown>,
    expected?: Record<string, unknown>,
    transitions = this.transitions
  ): Promise<boolean> {
    const normalizedMessage = message?.trim() || PIPELINE_STATUS_LOG_MESSAGES[status];

    return this.workflowManager.changeStatus({
      instanceId: pipelineId,
      status,
      transitions,
      type: WorkflowType.PIPELINE,
      message: normalizedMessage,
      fields: {
        ...fields,
        progress: PIPELINE_STATUS_PROGRESS[status],
        // Every move to `queued` is a new admission, with a new id; a worker's claim keeps it, so
        // a confirmed bulk action can tell the request the user saw from one queued again since.
        ...(status === PipelineStatus.queued
          ? { admissionId: new Types.ObjectId().toHexString() }
          : {}),
      },
      expected,
    });
  }

  /**
   * A status change sent through `changePipelineStatus`, which carries no execution identity.
   * It cannot end a running execution: the user stops one with `stopExperimentRun` and a worker
   * reports one with `failExperimentRun`/`completePipeline`, so a request meant for an earlier
   * execution cannot end a newer one of the same run. The transition is chosen from the status the
   * update matches, so a run that starts meanwhile is not affected.
   */
  changeStatusFromApi(input: ChangePipelineStatusInput) {
    return this.changeStatus(input, undefined, undefined, this.apiTransitions);
  }

  private readonly apiTransitions = this.transitions.filter(
    (transition) => transition.from !== PipelineStatus.running
  );

  /**
   * Ends an execution on its worker's report. Only transitions out of `running` apply: a run that
   * was stopped and queued again keeps its executionId, so a late failure report would otherwise
   * take the retry out of the queue. The transition follows the status the update matches.
   */
  endExecution(input: ChangePipelineStatusInput, expected: Record<string, unknown>) {
    return this.changeStatus(input, undefined, expected, this.executionTransitions);
  }

  private readonly executionTransitions = this.transitions.filter(
    (transition) => transition.from === PipelineStatus.running
  );
}
