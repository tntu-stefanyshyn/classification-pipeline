import { registerEnumType } from 'type-graphql';
import { ExperimentStatus } from '../../../modules/experiments/classes/ExperimentStatus';
import { PipelineStatus } from '../../pipeline/enums';

export const workflowStatusEnum = [
  ...new Set([...Object.values(ExperimentStatus), ...Object.values(PipelineStatus)]),
];

export type WorkflowStatus = ExperimentStatus | PipelineStatus;

export enum WorkflowType {
  EXPERIMENT = 'EXPERIMENT',
  PIPELINE = 'PIPELINE',
}

/**
 * The status a workflow starts in: an experiment is created («Створено»), a pipeline is idle
 * («Бездіяльність»). Each type has its own statuses and transitions; see `ExperimentManager` and
 * `PipelineManager`.
 */
export const INITIAL_WORKFLOW_STATUS = {
  [WorkflowType.EXPERIMENT]: ExperimentStatus.creating,
  [WorkflowType.PIPELINE]: PipelineStatus.idle,
} as const satisfies Record<WorkflowType, WorkflowStatus>;

/** Progress of a new workflow, in percent. */
export const INITIAL_WORKFLOW_PROGRESS = 0;

registerEnumType(WorkflowType, {
  name: 'WorkflowType',
  description: 'Kind of entity that a workflow tracks.',
  valuesConfig: {
    EXPERIMENT: { description: 'The status of an experiment.' },
    PIPELINE: { description: 'The status of a pipeline.' },
  },
});
