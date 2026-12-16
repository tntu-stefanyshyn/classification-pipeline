import { prop } from '@typegoose/typegoose';
import { Field, ObjectType } from 'type-graphql';
import { WorkflowStatus, workflowStatusEnum } from '../enums';

/** One status change of a workflow. Only real changes are recorded, never progress. */
@ObjectType({ description: 'One status change of a workflow.' })
export class WorkflowHistoryItem {
  @Field(() => String, { description: 'Status before the change.' })
  @prop({ required: true, enum: workflowStatusEnum, type: String })
  previousStatus!: WorkflowStatus;

  @Field(() => String, { description: 'Status after the change.' })
  @prop({ required: true, enum: workflowStatusEnum, type: String })
  nextStatus!: WorkflowStatus;

  @Field(() => String, { nullable: true, description: 'Note written with the change.' })
  @prop({ required: false, type: String })
  message?: string;

  @Field(() => Date, { description: 'When the status changed.' })
  @prop({ required: true, type: () => Date })
  createdAt!: Date;
}
