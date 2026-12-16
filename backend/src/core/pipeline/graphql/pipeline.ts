import { Arg, Ctx, FieldResolver, Float, ID, Mutation, Query, Resolver, Root } from 'type-graphql';
import { Pipeline, PipelineBaseService } from '../../../core/pipeline';
import { GraphNode } from '../../../modules/experiments/classes/GraphNode';
import { GraphStructureModel } from '../../../modules/experiments/models/GraphStructureModel';
import { ComputationQueue } from '../../../modules/computations/classes/ComputationQueue';
import { UpdatePipelineProgressInput } from '../classes/UpdatePipelineProgressInput';
import { UpdatePipelineOptimizationInput } from '../classes/UpdatePipelineOptimizationInput';
import { AuthFlow } from '../../../modules/auth/services/AuthFlow';
import { ExperimentAccess } from '../../../modules/experiments/services/ExperimentAccess';
import { ObjectIdOrString } from '../../../types/context';
import type { GraphQLContext } from '../../../types/context';
import { WorkflowType } from '../../workflow/enums';
import { WorkflowManager } from '../../workflow/services/WorkflowManager';
import { PipelineHistoryItem } from '../classes/PipelineHistoryItem';
import { PipelineStatus } from '../enums';
import { ChangePipelineStatusInput } from '../classes/ChangePipelineStatusInput';
import { PIPELINE_STATUS_LOG_MESSAGES, PipelineManager } from '../services/PipelineManager';
import { ComputationManager } from '../../../modules/computations/services/ComputationManager';

@Resolver(() => Pipeline)
export class PipelineResolver {
  private readonly pipelineManager = new PipelineManager();
  private readonly computations = new ComputationManager();
  private readonly auth = new AuthFlow();
  private readonly access = new ExperimentAccess();
  private readonly workflowManager = new WorkflowManager();

  // #region FieldResolver
  @FieldResolver(() => [GraphNode], { description: 'The graph nodes of the path, in order.' })
  async pathNodes(@Root() { experimentId, pathNodeIds }: Pipeline): Promise<GraphNode[]> {
    const graphNodes = await GraphStructureModel.aggregate<GraphNode>([
      { $match: { experimentId } },
      { $unwind: '$nodes' },
      { $replaceRoot: { newRoot: '$nodes' } },
      { $match: { _id: { $in: pathNodeIds } } },
    ]);

    const nodeMap = new Map(graphNodes.map((n) => [n._id.toString(), n]));

    const orderedNodes = pathNodeIds
      .map((id) => nodeMap.get(id.toString()))
      .filter(Boolean) as typeof graphNodes;

    return orderedNodes;
  }

  @FieldResolver(() => PipelineStatus, { description: 'Current status of the pipeline.' })
  async status(@Root() pipeline: Pipeline) {
    return (await this.workflowOf(pipeline)).status as PipelineStatus;
  }

  @FieldResolver(() => Float, {
    nullable: true,
    description: 'Progress of the current run in percent (0 to 100).',
  })
  async progress(@Root() pipeline: Pipeline) {
    return (await this.workflowOf(pipeline)).progress;
  }

  @FieldResolver(() => [PipelineHistoryItem], {
    description: 'Status changes of the pipeline, oldest first.',
  })
  async history(@Root() pipeline: Pipeline): Promise<PipelineHistoryItem[]> {
    return (await this.workflowOf(pipeline)).history.map((item) => ({
      message: item.message || PIPELINE_STATUS_LOG_MESSAGES[item.nextStatus as PipelineStatus],
      status: item.nextStatus as PipelineStatus,
      createdAt: item.createdAt,
    }));
  }

  @FieldResolver(() => ID, {
    nullable: true,
    description:
      'Id of the current queue admission: new every time the pipeline is queued and kept when a worker takes it. A bulk action sends it back with the pipelines the user confirmed.',
  })
  async admissionId(@Root() pipeline: Pipeline) {
    return (await this.workflowOf(pipeline)).admissionId ?? null;
  }

  // The fields of one pipeline object share one read of its workflow. A pipeline without one (its
  // creator stopped before writing it) gets it in its initial state.
  private readonly workflows = new WeakMap<object, ReturnType<WorkflowManager['getWorkflow']>>();
  private workflowOf(pipeline: Pipeline) {
    let workflow = this.workflows.get(pipeline);
    if (!workflow) {
      workflow = this.workflowManager.getWorkflow({
        instanceId: pipeline._id,
        type: WorkflowType.PIPELINE,
      });
      this.workflows.set(pipeline, workflow);
    }
    return workflow;
  } // #endregion FieldResolver

  // #region Query
  @Query(() => [Pipeline], {
    description: 'The pipelines of an experiment, optionally of one queue. Owner or worker.',
  })
  async pipelines(
    @Arg('experimentId', () => ID, { description: 'Id of the experiment.' })
    experimentId: ObjectIdOrString,
    @Ctx() context: GraphQLContext,
    @Arg('queue', () => ComputationQueue, {
      nullable: true,
      description: 'Return only the pipelines of this queue.',
    })
    queue?: ComputationQueue
  ): Promise<Pipeline[]> {
    const principal = await this.auth.authenticate(context.req);
    await this.access.assertExperimentAccess(principal, experimentId);
    return PipelineBaseService.listByExperiment(experimentId, queue);
  }

  @Query(() => Pipeline, { nullable: true, description: 'One pipeline by id. Owner or worker.' })
  async pipeline(
    @Arg('pipelineId', () => ID, { description: 'Id of the pipeline.' })
    pipelineId: ObjectIdOrString,
    @Ctx() context: GraphQLContext
  ): Promise<Pipeline | null> {
    const principal = await this.auth.authenticate(context.req);
    await this.access.assertPipelineAccess(principal, pipelineId);
    return PipelineBaseService.getById(pipelineId);
  }
  // #endregion Query

  // #region Mutation
  @Mutation(() => Pipeline, {
    description:
      'Stores the progress and a message of a running pipeline. Ignored when the execution is no longer current. Worker operation (service token).',
  })
  updatePipelineProgress(
    @Arg('input', () => UpdatePipelineProgressInput, {
      description: 'The pipeline, its execution, progress and message.',
    })
    input: UpdatePipelineProgressInput,
    @Ctx() context: GraphQLContext
  ): Promise<Pipeline> {
    this.auth.requireService(context.req);
    return PipelineBaseService.updatePipelineProgress(input);
  }

  @Mutation(() => Boolean, {
    description: 'Stores the optimization score of a pipeline. Worker operation (service token).',
  })
  async updatePipelineOptimization(
    @Arg('input', () => UpdatePipelineOptimizationInput, {
      description: 'The pipeline and its score.',
    })
    input: UpdatePipelineOptimizationInput,
    @Ctx() context: GraphQLContext
  ): Promise<boolean> {
    this.auth.requireService(context.req);
    await PipelineBaseService.updatePipelineOptimization(input);
    return true;
  }

  @Mutation(() => Boolean, {
    description:
      'Queues an idle pipeline or takes a queued one out of the queue. It cannot start a run or end a running one. Owner or worker.',
  })
  async changePipelineStatus(
    @Arg('input', () => ChangePipelineStatusInput, {
      description: 'The pipeline and the status to move to.',
    })
    input: ChangePipelineStatusInput,
    @Ctx() context: GraphQLContext
  ): Promise<boolean> {
    const principal = await this.auth.authenticate(context.req);
    await this.access.assertPipelineAccess(principal, input.pipelineId);
    // Runs start only through claimExperimentRun, which enforces one local run per machine.
    if (input.status === PipelineStatus.running) {
      throw new Error('Запуск можна почати лише через claimExperimentRun');
    }
    // Queueing an idle run may first have to reopen its experiment; see `prepareToQueue`.
    if (
      input.status === PipelineStatus.queued &&
      (
        await this.workflowManager.getWorkflow({
          instanceId: input.pipelineId,
          type: WorkflowType.PIPELINE,
        })
      ).status === PipelineStatus.idle
    ) {
      const { experimentId } = await PipelineBaseService.getById(input.pipelineId);
      await this.computations.prepareToQueue(experimentId);
    }
    // Already in that status: nothing changes and no history entry is added.
    await this.pipelineManager.changeStatusFromApi(input);
    return true;
  }
  // #endregion Mutation
}
