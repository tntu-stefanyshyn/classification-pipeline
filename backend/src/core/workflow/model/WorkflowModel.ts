import { getModelForClass } from '@typegoose/typegoose';

import { Workflow } from '../classes/Workflow';

export const workflowsCollectionName = 'workflows';

export const WorkflowModel = getModelForClass(Workflow, {
  schemaOptions: { collection: workflowsCollectionName },
});

/** Name of the unique `{ instanceId, type }` index: one workflow per experiment or pipeline. */
export const WORKFLOW_INSTANCE_INDEX_NAME = 'instanceId_1_type_1';

/**
 * Builds the index that keeps one workflow per experiment or pipeline; it also serves every status
 * read by instance (`getWorkflow`, the `$lookup` from pipelines). Not declared on `Workflow`: it
 * can only be built once the migrations have merged the duplicates older versions created, so the
 * backend calls this after them. Idempotent.
 */
export const ensureWorkflowUniqueIndex = () =>
  WorkflowModel.collection.createIndex(
    { instanceId: 1, type: 1 },
    { unique: true, name: WORKFLOW_INSTANCE_INDEX_NAME }
  );

// Not declared on `Workflow`, so the backend does not wait for them at startup.
export const createWorkflowReadIndexes = () =>
  WorkflowModel.collection.createIndexes([
    // The `$match` of the `claimNextRun` aggregation and the queue summaries.
    { key: { type: 1, status: 1 } },
  ]);
