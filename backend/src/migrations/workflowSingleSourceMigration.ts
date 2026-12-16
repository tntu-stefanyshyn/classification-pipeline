import type { AnyBulkWriteOperation, Collection, Document } from 'mongodb';
import { Types } from 'mongoose';

import { EXPERIMENT_STATUS_VALUES } from '../modules/experiments/classes/ExperimentStatus';
import { ExperimentModel } from '../modules/experiments/models/ExperimentModel';
import { PipelineStatus } from '../core/pipeline/enums';
import { PipelineModel } from '../core/pipeline/models/PipelineModel';
import {
  INITIAL_WORKFLOW_PROGRESS,
  INITIAL_WORKFLOW_STATUS,
  WorkflowStatus,
  WorkflowType,
} from '../core/workflow/enums';
import {
  ensureWorkflowUniqueIndex,
  WORKFLOW_INSTANCE_INDEX_NAME,
  WorkflowModel,
} from '../core/workflow/model/WorkflowModel';
import type { Migration } from './types';

const migrationName = 'workflow-single-source-of-status-progress-history';

// Index of the old `rerun` flag; the unique `{ instanceId, type }` index replaces it.
const RERUN_INDEX_NAME = 'instanceId_1';
const NAMESPACE_NOT_FOUND = 26;
const INDEX_NOT_FOUND = 27;

type HistoryEntry = {
  previousStatus?: WorkflowStatus;
  nextStatus?: WorkflowStatus | null;
  message?: string;
  createdAt?: Date;
};

type RawWorkflow = {
  _id: Types.ObjectId;
  instanceId: Types.ObjectId;
  type: WorkflowType;
  createdAt?: Date;
  history?: HistoryEntry[];
};

const PIPELINE_STATUS_VALUES = Object.values(PipelineStatus) as string[];

/** A stored pipeline status as it is today: removed statuses all became `idle`. */
const pipelineStatusOf = (value: unknown): PipelineStatus =>
  PIPELINE_STATUS_VALUES.includes(value as string)
    ? (value as PipelineStatus)
    : PipelineStatus.idle;

const experimentStatusOf = (value: unknown) =>
  EXPERIMENT_STATUS_VALUES.includes(value as never)
    ? (value as WorkflowStatus)
    : INITIAL_WORKFLOW_STATUS[WorkflowType.EXPERIMENT];

const progressOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : undefined;

const time = (date?: Date) => (date ? new Date(date).getTime() : 0);

/** Only real status changes: the entry each workflow used to start with has no `nextStatus`. */
const isTransition = (entry: HistoryEntry) =>
  Boolean(entry.previousStatus && entry.nextStatus && entry.previousStatus !== entry.nextStatus);

/**
 * The transitions of a pipeline written before workflows existed, derived from its own history:
 * an entry whose status differs from the one before it is a status change, the others were
 * progress lines. A pipeline started `idle`.
 */
const transitionsFromPipelineHistory = (history: unknown): HistoryEntry[] => {
  if (!Array.isArray(history)) return [];
  const transitions: HistoryEntry[] = [];
  let previous: PipelineStatus = PipelineStatus.idle;
  for (const entry of history as { status?: unknown; message?: string; createdAt?: Date }[]) {
    if (entry?.status == null) continue;
    const next = pipelineStatusOf(entry.status);
    if (next === previous) continue;
    transitions.push({
      previousStatus: previous,
      nextStatus: next,
      ...(entry.message ? { message: entry.message } : {}),
      createdAt: entry.createdAt ?? new Date(0),
    });
    previous = next;
  }
  return transitions;
};

/** The old non-unique read index has the unique index's name, and the `rerun` one is replaced. */
const dropReplacedIndexes = async () => {
  let indexes: Document[];
  try {
    indexes = await WorkflowModel.collection.indexes();
  } catch (error) {
    if ((error as { code?: number }).code === NAMESPACE_NOT_FOUND) return 0;
    throw error;
  }
  let dropped = 0;
  for (const index of indexes) {
    const replaced =
      (index.name === WORKFLOW_INSTANCE_INDEX_NAME && !index.unique) ||
      (index.name === RERUN_INDEX_NAME && index.partialFilterExpression?.rerun === true);
    if (!replaced) continue;
    try {
      await WorkflowModel.collection.dropIndex(index.name as string);
      dropped += 1;
    } catch (error) {
      if ((error as { code?: number }).code !== INDEX_NOT_FOUND) throw error;
    }
  }
  return dropped;
};

/**
 * Older versions could leave several workflows for one instance. The newest is the one every
 * status change used (`getWorkflow` read the newest), so it is kept with the transitions of all
 * of them in time order; the others are deleted.
 */
const mergeDuplicates = async () => {
  const groups = await WorkflowModel.collection
    .aggregate<{ ids: Types.ObjectId[] }>([
      { $group: { _id: { instanceId: '$instanceId', type: '$type' }, ids: { $push: '$_id' } } },
      { $match: { 'ids.1': { $exists: true } } },
    ])
    .toArray();

  let changed = 0;
  for (const { ids } of groups) {
    const workflows = (await WorkflowModel.collection
      .find({ _id: { $in: ids } })
      .toArray()) as unknown as RawWorkflow[];
    workflows.sort((a, b) => time(b.createdAt) - time(a.createdAt) || (b._id > a._id ? 1 : -1));
    const [kept, ...others] = workflows;

    const seen = new Set<string>();
    const history = workflows
      .flatMap((workflow) => workflow.history ?? [])
      .filter(isTransition)
      .filter((entry) => {
        const key = [entry.previousStatus, entry.nextStatus, time(entry.createdAt)].join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => time(a.createdAt) - time(b.createdAt));

    // Written before the others are deleted: a second run after a crash merges the same entries.
    await WorkflowModel.collection.updateOne({ _id: kept._id }, { $set: { history } });
    const { deletedCount } = await WorkflowModel.collection.deleteMany({
      _id: { $in: others.map((workflow) => workflow._id) },
    });
    changed += 1 + deletedCount;
  }
  return changed;
};

/**
 * Every experiment and pipeline gets its workflow: one written before workflows existed keeps the
 * status, progress and transitions stored on it; any other starts in the initial state.
 */
const createMissingWorkflows = async () => {
  const missing = (collection: Collection, type: WorkflowType) =>
    collection
      .aggregate([
        {
          $lookup: {
            from: WorkflowModel.collection.collectionName,
            let: { id: '$_id' },
            pipeline: [
              { $match: { $expr: { $eq: ['$instanceId', '$$id'] }, type } },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'workflow',
          },
        },
        { $match: { workflow: { $size: 0 } } },
      ])
      .toArray();

  const operations: AnyBulkWriteOperation[] = [];
  const insert = (
    instanceId: Types.ObjectId,
    type: WorkflowType,
    status: WorkflowStatus,
    progress: number,
    history: HistoryEntry[],
    createdAt?: Date
  ) => {
    const now = new Date();
    operations.push({
      updateOne: {
        filter: { instanceId, type },
        update: {
          $setOnInsert: {
            status,
            progress,
            history,
            createdAt: createdAt ?? now,
            updatedAt: now,
          },
        },
        upsert: true,
      },
    });
  };

  for (const pipeline of await missing(PipelineModel.collection, WorkflowType.PIPELINE)) {
    const history = transitionsFromPipelineHistory(pipeline.history);
    const status =
      pipeline.status != null
        ? pipelineStatusOf(pipeline.status)
        : (history.at(-1)?.nextStatus ?? PipelineStatus.idle);
    insert(
      pipeline._id,
      WorkflowType.PIPELINE,
      status as WorkflowStatus,
      progressOf(pipeline.progress) ?? INITIAL_WORKFLOW_PROGRESS,
      history,
      pipeline.createdAt
    );
  }
  for (const experiment of await missing(ExperimentModel.collection, WorkflowType.EXPERIMENT)) {
    insert(
      experiment._id,
      WorkflowType.EXPERIMENT,
      experimentStatusOf(experiment.status),
      progressOf(experiment.optimization?.progress) ?? INITIAL_WORKFLOW_PROGRESS,
      [],
      experiment.createdAt
    );
  }

  if (operations.length === 0) return 0;
  const result = await WorkflowModel.collection.bulkWrite(operations, { ordered: false });
  return result.upsertedCount;
};

/** The progress the pipelines and experiments stored moves to their workflows. */
const moveProgress = async () => {
  const operations: AnyBulkWriteOperation[] = [];
  const move = (instanceId: Types.ObjectId, type: WorkflowType, value: unknown) => {
    const progress = progressOf(value);
    if (progress === undefined) return;
    operations.push({
      updateOne: {
        filter: { instanceId, type, progress: { $exists: false } },
        update: { $set: { progress } },
      },
    });
  };

  const pipelines = PipelineModel.collection.find(
    { progress: { $exists: true } },
    { projection: { progress: 1 } }
  );
  for await (const pipeline of pipelines) {
    move(pipeline._id as Types.ObjectId, WorkflowType.PIPELINE, pipeline.progress);
  }
  const experiments = ExperimentModel.collection.find(
    { 'optimization.progress': { $exists: true } },
    { projection: { 'optimization.progress': 1 } }
  );
  for await (const experiment of experiments) {
    move(
      experiment._id as Types.ObjectId,
      WorkflowType.EXPERIMENT,
      (experiment as Document).optimization?.progress
    );
  }

  let changed = 0;
  if (operations.length > 0) {
    changed += (await WorkflowModel.collection.bulkWrite(operations, { ordered: false }))
      .modifiedCount;
  }
  const { modifiedCount } = await WorkflowModel.collection.updateMany(
    { progress: { $exists: false } },
    { $set: { progress: INITIAL_WORKFLOW_PROGRESS } }
  );
  return changed + modifiedCount;
};

export const workflowSingleSourceMigration: Migration = {
  name: migrationName,
  run: async () => {
    let changed = await dropReplacedIndexes();
    changed += await mergeDuplicates();
    changed += await createMissingWorkflows();
    changed += await moveProgress();

    // The entry every workflow used to start with is not a transition: a new history is empty.
    changed += (
      await WorkflowModel.collection.updateMany({ history: { $elemMatch: { nextStatus: null } } }, {
        $pull: { history: { nextStatus: null } },
      } as Document)
    ).modifiedCount;
    changed += (
      await WorkflowModel.collection.updateMany(
        { rerun: { $exists: true } },
        { $unset: { rerun: '' } }
      )
    ).modifiedCount;

    // Everything above was copied: the workflow is now the only store of these fields.
    changed += (
      await PipelineModel.collection.updateMany(
        {
          $or: [
            { status: { $exists: true } },
            { progress: { $exists: true } },
            { history: { $exists: true } },
          ],
        },
        { $unset: { status: '', progress: '', history: '' } }
      )
    ).modifiedCount;
    changed += (
      await ExperimentModel.collection.updateMany(
        { $or: [{ status: { $exists: true } }, { 'optimization.progress': { $exists: true } }] },
        { $unset: { status: '', 'optimization.progress': '' } }
      )
    ).modifiedCount;

    await ensureWorkflowUniqueIndex();
    return changed;
  },
};
