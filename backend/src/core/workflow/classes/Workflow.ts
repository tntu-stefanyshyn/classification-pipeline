import { index, prop } from '@typegoose/typegoose';
import { TimeStamps } from '@typegoose/typegoose/lib/defaultClasses';
import { Types } from 'mongoose';
import { Field, Float, ID, ObjectType } from 'type-graphql';
import { WorkflowHistoryItem } from './WorkflowHistoryItem';
import {
  INITIAL_WORKFLOW_PROGRESS,
  WorkflowStatus,
  workflowStatusEnum,
  WorkflowType,
} from '../enums';
import { ObjectIdOrString } from '../../../types/context';
import { PipelineStatus } from '../../pipeline/enums';

// One running local run per machine: the claim sets the hostname in the same update that moves the
// run to `running`, and the run leaves this index in the update that moves it out of `running`.
@index(
  { machineHostname: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: WorkflowType.PIPELINE,
      status: PipelineStatus.running,
      machineHostname: { $exists: true },
    },
  }
)
// Declare only what must exist before the backend starts: `WorkflowModel.init()` waits for every
// index declared here. Read indexes go to `createWorkflowReadIndexes` so they build in the background.
// One workflow per experiment or pipeline: the unique `{ instanceId, type }` index is built by
// `ensureWorkflowUniqueIndex` after the migrations, which first merge duplicates that older
// versions left. Declared here, its build would fail on such a database before they could run.
@ObjectType({
  description:
    'The status, progress and status history of one experiment or one pipeline. Every experiment and every pipeline has exactly one.',
})
export class Workflow extends TimeStamps {
  @Field(() => ID, { description: 'Id of the workflow document.' })
  _id!: Types.ObjectId;

  @Field(() => WorkflowType, { description: 'Whether it tracks an experiment or a pipeline.' })
  @prop({ required: true, enum: WorkflowType, type: String })
  type!: WorkflowType;

  @Field(() => ID, { description: 'Id of the experiment or the pipeline.' })
  @prop({ required: true, type: () => Types.ObjectId })
  instanceId!: ObjectIdOrString;

  @Field(() => String, {
    description: 'Current status (an `ExperimentStatus` or a `PipelineStatus` value).',
  })
  @prop({ required: true, enum: workflowStatusEnum, type: String })
  status!: WorkflowStatus;

  @Field(() => Float, { description: 'Current progress in percent (0 to 100).' })
  @prop({ required: true, min: 0, max: 100, default: INITIAL_WORKFLOW_PROGRESS, type: Number })
  progress!: number;

  /**
   * Status changes, oldest first; empty for a new workflow. An entry is pushed in the same update
   * that changes `status`, so the two always agree. Setting the current status again adds none.
   */
  @Field(() => [WorkflowHistoryItem], { description: 'Status changes, oldest first.' })
  @prop({ _id: false, type: () => [WorkflowHistoryItem], required: true, default: [] })
  history!: WorkflowHistoryItem[];

  @prop({ type: () => String })
  machineHostname?: string;

  /** Id of the pipeline's current queue admission: new on every move to `queued`. */
  @prop({ type: () => String })
  admissionId?: string;

  /** Number of the pipeline's current execution, set by the claim that starts it. */
  @prop({ type: () => Number })
  executionId?: number;

  @Field(() => Date, { description: 'When the workflow was created.' })
  declare createdAt: Date;
}
