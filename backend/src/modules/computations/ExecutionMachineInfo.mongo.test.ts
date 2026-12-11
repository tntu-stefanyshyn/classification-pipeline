import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import mongoose, { Types } from 'mongoose';
import { PipelineModel } from '../../core/pipeline';
import { PipelineStatus } from '../../core/pipeline/enums';
import { PipelineResolver } from '../../core/pipeline/graphql/pipeline';
import { WorkflowModel } from '../../core/workflow/model/WorkflowModel';
import { WorkflowType } from '../../core/workflow/enums';
import { ExperimentModel } from '../experiments/models/ExperimentModel';
import { AuthFlow } from '../auth/services/AuthFlow';
import { ExperimentAccess } from '../experiments/services/ExperimentAccess';
import { ComputationManager } from './services/ComputationManager';
import { ComputationResolver } from './graphql/computation';
import { ComputationQueue } from './classes/ComputationQueue';
import { buildGraphqlSchema, executeGraphql, toPlainValue } from '../../test/graphqlTestUtils';
import { stub } from '../../test/testUtils';

const uri = process.env.MONGODB_TEST_URI;
const skip = uri ? false : 'MONGODB_TEST_URI is not set';
const setup = async (t: TestContext) => {
  await mongoose.connect(uri!, { dbName: `r033-test-${process.pid}-${Date.now()}` });
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const experiment = await ExperimentModel.create({
    name: 'metadata test',
    createdById: new Types.ObjectId(),
  });
  const pipeline = await PipelineModel.create({
    experimentId: experiment._id,
    graphStructureId: new Types.ObjectId(),
    pathNodeIds: [],
    queue: ComputationQueue.cloud,
    executionId: 1,
    machineInfo: { hostname: 'submission-server', cores: 2, memoryGb: 4 },
  });
  await WorkflowModel.create({
    instanceId: pipeline._id,
    type: WorkflowType.PIPELINE,
    status: PipelineStatus.running,
    executionId: 1,
  });
  return { experiment, pipeline, manager: new ComputationManager() as any };
};

test(
  'executor metadata roundtrips through GraphQL and storage; stale execution changes neither document',
  { skip },
  async (t) => {
    const { experiment, pipeline, manager } = await setup(t);
    stub(t, AuthFlow.prototype as any, 'requireService', () => undefined);
    stub(t, AuthFlow.prototype as any, 'authenticate', async () => ({ kind: 'service' }));
    stub(t, ExperimentAccess.prototype as any, 'assertPipelineAccess', async () => undefined);
    const schema = buildGraphqlSchema([ComputationResolver, PipelineResolver]);
    const report = async (executionId: string, machineInfo: unknown) =>
      executeGraphql(
        schema,
        `
    mutation($input: UpdatePipelineMachineInfoInput!) { updatePipelineMachineInfo(input: $input) }
  `,
        { variables: { input: { pipelineId: String(pipeline._id), executionId, machineInfo } } }
      );
    const current = await report('1', {
      hostname: 'executor',
      instanceType: 'g5.2xlarge',
      gpuCount: 1,
      gpuModel: 'A10G',
      cores: 8,
      memoryGb: 32,
      containerVcpus: 2,
      containerMemoryGb: 6,
    });
    assert.equal(current.errors, undefined);
    assert.equal(current.data?.updatePipelineMachineInfo, true);
    const query = await executeGraphql(
      schema,
      `query($id: ID!) { pipeline(pipelineId: $id) { machineInfo { hostname instanceType gpuCount cores memoryGb containerVcpus containerMemoryGb } } }`,
      { variables: { id: String(pipeline._id) } }
    );
    assert.equal(query.errors, undefined);
    assert.deepEqual(toPlainValue(query.data), {
      pipeline: {
        machineInfo: {
          hostname: 'executor',
          instanceType: 'g5.2xlarge',
          gpuCount: 1,
          cores: 8,
          memoryGb: 32,
          containerVcpus: 2,
          containerMemoryGb: 6,
        },
      },
    });
    const oldInfo = (await PipelineModel.findById(pipeline._id).lean())!.machineInfo;
    assert.equal(
      (await ExperimentModel.findById(experiment._id).lean())?.computationHosts?.[0]?.hostname,
      'executor'
    );
    await PipelineModel.updateOne(
      { _id: pipeline._id },
      { $set: { executionId: 2 }, $unset: { machineInfo: '' } }
    );
    assert.equal(
      (await report('2', { hostname: 'new-executor', gpuCount: 0 })).data
        ?.updatePipelineMachineInfo,
      true
    );
    assert.equal(
      (await report('1', { hostname: 'stale', gpuCount: 9 })).data?.updatePipelineMachineInfo,
      false
    );
    // Delay the old execution's experiment registration until the new report has been stored.
    await manager.registerMachineInfo(experiment._id, oldInfo);
    const stored = await PipelineModel.findById(pipeline._id).lean();
    const hosts = (await ExperimentModel.findById(experiment._id).lean())!.computationHosts!;
    assert.equal(stored?.machineInfo?.hostname, 'new-executor');
    assert.equal(hosts[0].hostname, 'new-executor');
    assert.equal((hosts[0] as any).gpuCount, 0);
    assert.equal(hosts[0].gpuModel, undefined);
    assert.equal((hosts[0] as any).instanceType, undefined);
    assert.equal((hosts[0] as any).executionId, 2);
  }
);

test(
  'cloud claim ignores submitting host and clears inherited characteristics; local claims retain theirs',
  { skip },
  async (t) => {
    const { experiment, pipeline, manager } = await setup(t);
    await WorkflowModel.updateOne(
      { instanceId: pipeline._id },
      { $set: { status: PipelineStatus.queued } }
    );
    const claimed = await manager.claimNextRun(ComputationQueue.cloud, {
      hostname: 'submission-server',
      cores: 2,
      memoryGb: 4,
    });
    assert.equal(claimed.executionId, 2);
    assert.equal(claimed.machineInfo?.hostname, undefined);
    assert.equal(
      (await PipelineModel.findById(pipeline._id).lean())?.machineInfo?.hostname,
      undefined
    );
    const cloud = (await ExperimentModel.findById(experiment._id).lean())!.computationHosts!.find(
      (h) => h.queue === ComputationQueue.cloud
    )!;
    assert.equal(cloud.hostname, undefined);
    const local = await PipelineModel.create({
      experimentId: experiment._id,
      graphStructureId: new Types.ObjectId(),
      pathNodeIds: [],
      queue: ComputationQueue.local,
    });
    await WorkflowModel.create({
      instanceId: local._id,
      type: WorkflowType.PIPELINE,
      status: PipelineStatus.queued,
    });
    await manager.claimNextRun(ComputationQueue.local, {
      hostname: 'my-desktop',
      cores: 12,
      memoryGb: 16,
    });
    assert.equal(
      (await PipelineModel.findById(local._id).lean())?.machineInfo?.hostname,
      'my-desktop'
    );
    const hosts = (await ExperimentModel.findById(experiment._id).lean())!.computationHosts!;
    assert.equal(hosts.length, 2);
    assert.equal(hosts.find((h) => h.queue === ComputationQueue.local)?.hostname, 'my-desktop');
  }
);

test(
  'stopped executions and malformed execution ids cannot report metadata',
  { skip },
  async (t) => {
    const { pipeline, manager } = await setup(t);
    await PipelineModel.updateOne({ _id: pipeline._id }, { $set: { stoppedExecutionId: 1 } });
    assert.equal(
      await manager.updatePipelineMachineInfo({
        pipelineId: String(pipeline._id),
        executionId: '1',
        machineInfo: { hostname: 'stopped' },
      }),
      false
    );
    await assert.rejects(
      () =>
        manager.updatePipelineMachineInfo({
          pipelineId: String(pipeline._id),
          executionId: 'bad',
          machineInfo: {},
        }),
      /executionId/
    );
  }
);

test(
  'snapshot execution fence takes priority over clock order, while concurrent queues survive',
  { skip },
  async (t) => {
    const { experiment, pipeline, manager } = await setup(t);
    const source = { pipelineId: String(pipeline._id), queue: ComputationQueue.cloud };
    await manager.registerMachineInfo(experiment._id, {
      ...source,
      executionId: 1,
      hostname: 'old',
      lastSeenAt: new Date('2026-12-11T12:00:02Z'),
    });
    await manager.registerMachineInfo(experiment._id, {
      ...source,
      executionId: 2,
      lastSeenAt: new Date('2026-12-11T12:00:01Z'),
    });
    let host = (await ExperimentModel.findById(experiment._id).lean())!.computationHosts![0];
    assert.equal(host.executionId, 2);
    assert.equal(host.hostname, undefined);
    await Promise.all([
      manager.registerMachineInfo(experiment._id, {
        ...source,
        executionId: 1,
        hostname: 'delayed-old',
        lastSeenAt: new Date('2026-12-11T12:00:03Z'),
      }),
      manager.registerMachineInfo(experiment._id, {
        pipelineId: String(new Types.ObjectId()),
        queue: ComputationQueue.local,
        executionId: 1,
        hostname: 'local',
        lastSeenAt: new Date('2026-12-11T12:00:02Z'),
      }),
    ]);
    const hosts = (await ExperimentModel.findById(experiment._id).lean())!.computationHosts!;
    assert.equal(hosts.length, 2);
    host = hosts.find((h) => h.queue === ComputationQueue.cloud)!;
    assert.equal(host.executionId, 2);
    assert.equal(host.hostname, undefined);
    assert.equal(hosts.find((h) => h.queue === ComputationQueue.local)?.hostname, 'local');
  }
);
