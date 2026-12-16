import { Transitions } from './WorkflowManager.types.';
import { WorkflowModel } from '../model/WorkflowModel';
import { ObjectIdOrString } from '../../../types/context';
import {
  INITIAL_WORKFLOW_PROGRESS,
  INITIAL_WORKFLOW_STATUS,
  WorkflowStatus,
  WorkflowType,
} from '../enums';
import { WorkflowTransitionConflictError } from '../errors';
import { SortOrder } from 'mongoose';
import { ExperimentModel } from '../../../modules/experiments/models/ExperimentModel';
import { PipelineModel } from '../../pipeline/models/PipelineModel';
import { DUPLICATE_KEY_ERROR } from '../../../modules/computations/constants';

export class WorkflowManager {
  /**
   * The workflow of an instance, or the newest one matching `status`. An experiment or pipeline
   * that exists without one (its creator stopped between the two inserts) gets it here, in its
   * initial state: every experiment and pipeline has a workflow.
   */
  getWorkflow = async <T>({
    type,
    instanceId,
    sortBy = { createdAt: -1 },
    status,
  }: {
    instanceId?: ObjectIdOrString;
    status?: T;
    type: WorkflowType;
    sortBy?: Record<string, SortOrder>;
  }) => {
    const workflow = await WorkflowModel.findOne({
      ...(instanceId ? { instanceId } : {}),
      ...(status ? { status } : {}),
      type,
    })
      .sort(sortBy)
      .lean();
    if (workflow) return workflow;
    if (instanceId && !status && (await this.instanceExists(type, instanceId))) {
      return this.ensureWorkflow({ type, instanceId });
    }
    throw new Error('Робочий процес не знайдено');
  };

  /**
   * Atomic get-or-create of the one workflow of an instance: a new one starts in the type's initial
   * status with progress 0 and an empty history, an existing one is returned as it is. Called with
   * the instance's creation and again by any reader that finds it missing; the unique
   * `{ instanceId, type }` index makes repeated and simultaneous calls share one document.
   */
  ensureWorkflow = async ({
    type,
    instanceId,
  }: {
    type: WorkflowType;
    instanceId: ObjectIdOrString;
  }) => {
    const filter = { instanceId, type };
    try {
      const workflow = await WorkflowModel.findOneAndUpdate(
        filter,
        {
          $setOnInsert: {
            status: INITIAL_WORKFLOW_STATUS[type],
            progress: INITIAL_WORKFLOW_PROGRESS,
            history: [],
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: false }
      ).lean();
      if (workflow) return workflow;
    } catch (error) {
      // A simultaneous call inserted it first: that document is the workflow.
      if ((error as { code?: number }).code !== DUPLICATE_KEY_ERROR) throw error;
    }
    const existing = await WorkflowModel.findOne(filter).lean();
    if (!existing) throw new Error('Робочий процес не знайдено');
    return existing;
  };

  private async instanceExists(type: WorkflowType, instanceId: ObjectIdOrString) {
    const found =
      type === WorkflowType.EXPERIMENT
        ? await ExperimentModel.exists({ _id: instanceId })
        : await PipelineModel.exists({ _id: instanceId });
    return Boolean(found);
  }

  /**
   * Moves the workflow to `status` along `transitions`. The status and its history entry are
   * written by one conditional update, so they cannot disagree after a failure, and of two
   * simultaneous changes from the same status only one wins. Returns false, writing nothing, when
   * the workflow is already in `status`: setting the current status again is not a transition.
   */
  changeStatus = async <T extends WorkflowStatus>({
    transitions,
    instanceId,
    status,
    type,
    message,
    fields,
    expected,
  }: {
    transitions: Transitions<T>;
    instanceId: ObjectIdOrString;
    type: WorkflowType;
    status: T;
    message?: string;
    /** Written in the same update as the status. */
    fields?: Record<string, unknown>;
    /** Extra conditions for the update, checked atomically with the previous status. */
    expected?: Record<string, unknown>;
  }): Promise<boolean> => {
    const workflow = await this.getWorkflow({ instanceId, type });
    if (workflow.status === status) {
      // A change scoped to an execution that no longer matches lost its race to another one.
      if (expected && !(await WorkflowModel.exists({ ...expected, _id: workflow._id, status }))) {
        throw new WorkflowTransitionConflictError();
      }
      return false;
    }
    const transition = transitions.find(
      (transition) => transition.from === workflow.status && transition.to === status
    );
    if (!transition) throw new Error('TRANSITION_NOT_FOUND');
    const normalizedMessage =
      typeof message === 'string' && message.trim()
        ? message.trim()
        : `Перехід статусу: ${String(workflow.status)} -> ${String(status)}`;

    // Match the previous status so concurrent claimers cannot both win the transition.
    const { modifiedCount } = await WorkflowModel.updateOne(
      { ...expected, _id: workflow._id, status: workflow.status },
      {
        $set: { ...fields, status },
        $push: {
          history: {
            previousStatus: workflow.status,
            nextStatus: status,
            message: normalizedMessage,
            createdAt: new Date(),
          },
        },
      }
    );
    if (!modifiedCount) throw new WorkflowTransitionConflictError();
    const executionId = (fields?.executionId as number | undefined) ?? workflow.executionId;
    await transition?.sideEffect?.({ instanceId, executionId });
    return true;
  };

  /**
   * Replaces the current progress. It is not a status change, so the history is left alone.
   * Returns false when no workflow matches `expected` (for example a report of an execution that
   * is no longer current).
   */
  updateProgress = async ({
    type,
    instanceId,
    progress,
    expected,
  }: {
    type: WorkflowType;
    instanceId: ObjectIdOrString;
    progress: number;
    expected?: Record<string, unknown>;
  }): Promise<boolean> => {
    if (!Number.isFinite(progress) || progress < 0 || progress > 100) {
      throw new Error('Прогрес має бути числом від 0 до 100');
    }
    const { matchedCount } = await WorkflowModel.updateOne(
      { ...expected, instanceId, type },
      { $set: { progress } }
    );
    return matchedCount === 1;
  };
}
