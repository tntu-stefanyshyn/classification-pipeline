import { ComputationQueue } from '../../../modules/computations/classes/ComputationQueue';
import { Pipeline } from '../classes/Pipeline';
import { PipelineModel } from '../models/PipelineModel';
import { UpdatePipelineProgressInput } from '../classes/UpdatePipelineProgressInput';
import { UpdatePipelineOptimizationInput } from '../classes/UpdatePipelineOptimizationInput';
import { PipelineStatus } from '../enums';
import { ObjectIdOrString } from '../../../types/context';
import { executionFilter } from '../executionFilter';
import { WorkflowManager } from '../../workflow/services/WorkflowManager';
import { WorkflowType } from '../../workflow/enums';

class PipelineBaseServiceClass {
  private readonly workflowManager = new WorkflowManager();

  async listByExperiment(
    experimentId: ObjectIdOrString,
    queue?: ComputationQueue
  ): Promise<Pipeline[]> {
    return PipelineModel.find({ experimentId, ...(queue ? { queue } : {}) })
      .sort({ createdAt: -1 })
      .lean();
  }

  async getById(pipelineId: ObjectIdOrString): Promise<Pipeline> {
    const pipeline = await PipelineModel.findById(pipelineId).lean();
    if (!pipeline) throw new Error('Конвеєр не знайдено');
    return pipeline;
  }

  /**
   * A worker's report on its running execution. The progress replaces the current value on the
   * workflow and the message becomes the pipeline's `statusMessage`; neither is a status change, so
   * the history is left alone. A report of an execution that is no longer current changes nothing.
   */
  async updatePipelineProgress({
    pipelineId,
    progress,
    message,
    executionId,
  }: UpdatePipelineProgressInput): Promise<Pipeline> {
    const execution = executionFilter(executionId);

    if (typeof progress === 'number') {
      await this.workflowManager.updateProgress({
        type: WorkflowType.PIPELINE,
        instanceId: pipelineId,
        progress,
        expected: { ...execution, status: PipelineStatus.running },
      });
    }

    const statusMessage = message?.trim();
    if (statusMessage) {
      await PipelineModel.updateOne(
        { _id: pipelineId, ...execution, stoppedExecutionId: { $ne: execution.executionId } },
        { $set: { statusMessage } }
      );
    }

    return this.getById(pipelineId);
  }

  async updatePipelineOptimization({
    pipelineId,
    score,
  }: UpdatePipelineOptimizationInput): Promise<Pipeline> {
    await PipelineModel.updateOne(
      { _id: pipelineId },
      {
        $push: { optimizationScores: score },
      }
    ).lean();

    return this.getById(pipelineId);
  }
}

const PipelineBaseService = new PipelineBaseServiceClass();

export default PipelineBaseService;
