import { Field, ObjectType } from 'type-graphql';
import { PipelineStatus } from '../enums';

/** A status change of the pipeline, as the API returns it; stored on the pipeline's workflow. */
@ObjectType({
  description: 'One entry of the pipeline history: a status change of the pipeline.',
})
export class PipelineHistoryItem {
  @Field({ description: 'Text of the entry.' })
  message?: string;

  @Field(() => PipelineStatus, {
    description: 'Status of the pipeline after the change.',
  })
  status?: PipelineStatus;

  @Field({ description: 'When the entry was written.' })
  createdAt!: Date;
}
