import { prop } from '@typegoose/typegoose';
import { Field, Float, ID, InputType, Int, ObjectType } from 'type-graphql';
import { ComputationQueue } from '../../../modules/computations/classes/ComputationQueue';

@ObjectType({ description: 'Description of the machine that runs a pipeline.' })
export class PipelineMachineInfo {
  @Field(() => String, {
    nullable: true,
    description: 'EC2 instance type of the actual executor, when known.',
  })
  @prop({ trim: true })
  instanceType?: string;

  @Field(() => Int, {
    nullable: true,
    description:
      'Number of GPUs visible to the compute process. Zero means confirmed absent; missing means unknown.',
  })
  @prop({ min: 0 })
  gpuCount?: number;

  @Field(() => Float, {
    nullable: true,
    description:
      'Container CPU allocation in vCPUs as reported by ECS, separate from host logical CPUs.',
  })
  @prop({ min: 0 })
  containerVcpus?: number;

  @Field(() => Float, {
    nullable: true,
    description: 'Container memory limit in GiB (2^30 bytes), separate from host memory.',
  })
  @prop({ min: 0 })
  containerMemoryGb?: number;

  @Field(() => ID, {
    nullable: true,
    description: 'Pipeline that reported this environment snapshot.',
  })
  @prop({ trim: true })
  pipelineId?: string;

  @Field(() => ID, {
    nullable: true,
    description: 'Execution that reported this environment snapshot.',
  })
  @prop({ type: () => Number, min: 1 })
  executionId?: number;

  @Field({
    nullable: true,
    description:
      'Host name. A `local` claim must send it: only one `local` run can be running per host name.',
  })
  @prop({ trim: true })
  hostname?: string;

  @Field({
    nullable: true,
    description: 'Operating system platform, for example `win32` or `linux`.',
  })
  @prop({ trim: true })
  platform?: string;

  @Field({ nullable: true, description: 'CPU architecture, for example `x64`.' })
  @prop({ trim: true })
  arch?: string;

  @Field({ nullable: true, description: 'Operating system release.' })
  @prop({ trim: true })
  release?: string;

  @Field({ nullable: true, description: 'CPU model.' })
  @prop({ trim: true })
  cpuModel?: string;

  @Field({ nullable: true, description: 'GPU model, if known.' })
  @prop({ trim: true })
  gpuModel?: string;

  @Field(() => Int, {
    nullable: true,
    description: 'Number of logical CPUs on the executor host; not the container CPU limit.',
  })
  @prop({ min: 1 })
  cores?: number;

  @Field(() => Float, {
    nullable: true,
    description: 'Executor host memory in GiB (2^30 bytes); not the container memory limit.',
  })
  @prop({ min: 0 })
  memoryGb?: number;

  @Field({ nullable: true, description: 'Version of the application or worker.' })
  @prop({ trim: true })
  appVersion?: string;

  @Field(() => ComputationQueue, { nullable: true, description: 'Queue the machine serves.' })
  @prop({ enum: ComputationQueue, type: () => String })
  queue?: ComputationQueue;

  @Field(() => Date, { nullable: true, description: 'When the machine last claimed a run.' })
  @prop()
  lastSeenAt?: Date;
}

@InputType({ description: 'Description of the machine that a worker sends when it claims a run.' })
export class PipelineMachineInfoInput {
  @Field(() => String, {
    nullable: true,
    description: 'EC2 instance type of the actual executor, when known.',
  })
  instanceType?: string;

  @Field(() => Int, {
    nullable: true,
    description:
      'Number of GPUs visible to the compute process. Zero means confirmed absent; missing means unknown.',
  })
  gpuCount?: number;

  @Field(() => Float, {
    nullable: true,
    description:
      'Container CPU allocation in vCPUs as reported by ECS, separate from host logical CPUs.',
  })
  containerVcpus?: number;

  @Field(() => Float, {
    nullable: true,
    description: 'Container memory limit in GiB (2^30 bytes), separate from host memory.',
  })
  containerMemoryGb?: number;

  @Field({
    nullable: true,
    description:
      'Host name. A `local` claim must send it: only one `local` run can be running per host name.',
  })
  hostname?: string;

  @Field({
    nullable: true,
    description: 'Operating system platform, for example `win32` or `linux`.',
  })
  platform?: string;

  @Field({ nullable: true, description: 'CPU architecture, for example `x64`.' })
  arch?: string;

  @Field({ nullable: true, description: 'Operating system release.' })
  release?: string;

  @Field({ nullable: true, description: 'CPU model.' })
  cpuModel?: string;

  @Field({ nullable: true, description: 'GPU model, if known.' })
  gpuModel?: string;

  @Field(() => Int, {
    nullable: true,
    description: 'Number of logical CPUs on the executor host; not the container CPU limit.',
  })
  cores?: number;

  @Field(() => Float, {
    nullable: true,
    description: 'Executor host memory in GiB (2^30 bytes); not the container memory limit.',
  })
  memoryGb?: number;

  @Field({ nullable: true, description: 'Version of the application or worker.' })
  appVersion?: string;
}
