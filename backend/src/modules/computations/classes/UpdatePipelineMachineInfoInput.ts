import { Field, ID, InputType } from 'type-graphql';
import { PipelineMachineInfoInput } from '../../../core/pipeline/classes/PipelineMachineInfo';

@InputType({
  description: 'Executor metadata reported by the compute process for its claimed execution.',
})
export class UpdatePipelineMachineInfoInput {
  @Field(() => ID)
  pipelineId!: string;

  @Field(() => ID)
  executionId!: string;

  @Field(() => PipelineMachineInfoInput)
  machineInfo!: PipelineMachineInfoInput;
}
