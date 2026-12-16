import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import mongoose, { Types } from 'mongoose';

import { config } from '../../config/config';
import { ExperimentStatus } from '../../modules/experiments/classes/ExperimentStatus';
import { Experiments } from '../../modules/experiments/graphql/Experiments';
import { ExperimentModel } from '../../modules/experiments/models/ExperimentModel';
import { ExperimentManager } from '../../modules/experiments/services/ExperimentManager';
import { ComputationQueue } from '../../modules/computations/classes/ComputationQueue';
import { stub } from '../../test/testUtils';
import { PipelineBaseService } from '../pipeline';
import { PipelineStatus } from '../pipeline/enums';
import { PipelineModel } from '../pipeline/models/PipelineModel';
import { PipelineManager } from '../pipeline/services/PipelineManager';
import { WorkflowType } from './enums';
import { WorkflowTransitionConflictError } from './errors';
import { ensureWorkflowUniqueIndex, WorkflowModel } from './model/WorkflowModel';
import { WorkflowManager } from './services/WorkflowManager';

// The one-workflow guarantee rests on a unique index and atomic updates, so it is tested against a
// real MongoDB. CI provides the database (see Dockerfile.ci).
const uri = process.env.MONGODB_TEST_URI;
const skip = uri ? false : 'MONGODB_TEST_URI is not set';

// The backend builds the unique workflow index at startup, after the migrations.
const useDatabase = async (t: TestContext) => {
  await mongoose.connect(uri!, { dbName: `workflow-test-${process.pid}-${Date.now()}` });
  await WorkflowModel.init();
  await ensureWorkflowUniqueIndex();
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
};

const workflowsOf = (instanceId: Types.ObjectId) => WorkflowModel.find({ instanceId }).lean();

const createExperiment = () =>
  new ExperimentManager().create({ name: 'Experiment' } as any, String(new Types.ObjectId()));

/** Pipelines made the way the experiment's start makes them, left idle (no auto-queue). */
const createPipelines = async (t: TestContext) => {
  const cloud = config.computations.cloudWorkerEnabled;
  const local = config.computations.localWorkerEnabled;
  config.computations.cloudWorkerEnabled = false;
  config.computations.localWorkerEnabled = false;
  t.after(() => {
    config.computations.cloudWorkerEnabled = cloud;
    config.computations.localWorkerEnabled = local;
  });
  const manager = new PipelineManager();
  const [root, leaf] = [new Types.ObjectId(), new Types.ObjectId()];
  stub(t, manager as unknown as Record<string, unknown>, 'graphManager', {
    getByExperimentId: async () => ({
      _id: new Types.ObjectId(),
      settings: { queues: [ComputationQueue.cloud] },
      nodes: [
        { _id: root, parentId: undefined },
        { _id: leaf, parentId: root },
        { _id: new Types.ObjectId(), parentId: undefined },
      ],
    }),
  } as any);
  return manager.generatePipelinesFromGraphStructure(new Types.ObjectId());
};

const assertInitial = (workflow: any, type: WorkflowType, status: string) => {
  assert.equal(workflow.type, type);
  assert.equal(workflow.status, status);
  assert.equal(workflow.progress, 0);
  assert.deepEqual(workflow.history, []);
};

test(
  'a new experiment gets exactly one workflow: created, 0 %, no history',
  { skip },
  async (t) => {
    await useDatabase(t);

    const experiment = await createExperiment();

    const workflows = await workflowsOf(experiment._id);
    assert.equal(workflows.length, 1);
    assertInitial(workflows[0], WorkflowType.EXPERIMENT, ExperimentStatus.creating);
    // The experiment itself stores none of it.
    const stored = await ExperimentModel.collection.findOne({ _id: experiment._id });
    assert.equal(stored?.status, undefined);
    assert.equal(stored?.optimization?.progress, undefined);
  }
);

test('each new pipeline gets exactly one workflow: idle, 0 %, no history', { skip }, async (t) => {
  await useDatabase(t);

  const pipelines = await createPipelines(t);

  assert.equal(pipelines.length, 2);
  for (const pipeline of pipelines) {
    const workflows = await workflowsOf(pipeline._id);
    assert.equal(workflows.length, 1);
    assertInitial(workflows[0], WorkflowType.PIPELINE, PipelineStatus.idle);
    const stored = await PipelineModel.collection.findOne({ _id: pipeline._id });
    assert.equal(stored?.progress, undefined);
    assert.equal(stored?.history, undefined);
  }
});

test('a status change updates the status and appends one ordered entry', { skip }, async (t) => {
  await useDatabase(t);
  const experiment = await createExperiment();
  const before = new Date();

  assert.equal(
    await new ExperimentManager().changeStatus({
      experimentId: experiment._id,
      status: ExperimentStatus.configuring,
    }),
    true
  );

  const [workflow] = await workflowsOf(experiment._id);
  assert.equal(workflow.status, ExperimentStatus.configuring);
  assert.equal(workflow.history.length, 1);
  const [entry] = workflow.history;
  assert.equal(entry.previousStatus, ExperimentStatus.creating);
  assert.equal(entry.nextStatus, ExperimentStatus.configuring);
  assert.equal(entry.message, 'Перехід статусу: creating -> configuring');
  assert.ok(entry.createdAt >= before);

  // A pipeline's entries keep their order and carry the message given with the change.
  const [pipeline] = await createPipelines(t);
  const manager = new PipelineManager();
  await manager.changeStatus({ pipelineId: pipeline._id, status: PipelineStatus.queued });
  await manager.changeStatus(
    { pipelineId: pipeline._id, status: PipelineStatus.idle, message: '  Скасовано  ' },
    undefined
  );
  const [pipelineWorkflow] = await workflowsOf(pipeline._id);
  assert.deepEqual(
    pipelineWorkflow.history.map(({ previousStatus, nextStatus, message }) => ({
      previousStatus,
      nextStatus,
      message,
    })),
    [
      { previousStatus: 'idle', nextStatus: 'queued', message: 'Перехід у чергу' },
      { previousStatus: 'queued', nextStatus: 'idle', message: 'Скасовано' },
    ]
  );
  assert.ok(pipelineWorkflow.history[0].createdAt <= pipelineWorkflow.history[1].createdAt);
});

test(
  'setting the current status again adds no entry and runs no side effect',
  { skip },
  async (t) => {
    await useDatabase(t);
    const experiment = await createExperiment();
    const experiments = new ExperimentManager();
    const change = () =>
      experiments.changeStatus({
        experimentId: experiment._id,
        status: ExperimentStatus.configuring,
      });
    await change();

    // Through the manager (the API keeps answering true) and through the workflow manager.
    assert.equal(await change(), true);
    assert.equal(
      await new WorkflowManager().changeStatus({
        instanceId: experiment._id,
        type: WorkflowType.EXPERIMENT,
        status: ExperimentStatus.configuring,
        transitions: [],
      }),
      false
    );
    const [workflow] = await workflowsOf(experiment._id);
    assert.equal(workflow.history.length, 1);

    // A pipeline queued again keeps its admission: nothing is written.
    const [pipeline] = await createPipelines(t);
    const pipelines = new PipelineManager();
    await pipelines.changeStatus({ pipelineId: pipeline._id, status: PipelineStatus.queued });
    const queued = (await workflowsOf(pipeline._id))[0];
    assert.equal(
      await pipelines.changeStatus({ pipelineId: pipeline._id, status: PipelineStatus.queued }),
      false
    );
    const again = (await workflowsOf(pipeline._id))[0];
    assert.equal(again.history.length, 1);
    assert.equal(again.admissionId, queued.admissionId);
  }
);

test(
  'the same status set under a stale execution condition is a lost race',
  { skip },
  async (t) => {
    await useDatabase(t);
    const [pipeline] = await createPipelines(t);
    await WorkflowModel.updateOne(
      { instanceId: pipeline._id },
      { $set: { status: PipelineStatus.running, executionId: 2 } }
    );

    // A claim that read execution 1 finds the run already running as execution 2.
    await assert.rejects(
      () =>
        new PipelineManager().changeStatus(
          { pipelineId: pipeline._id, status: PipelineStatus.running },
          { executionId: 2 },
          { executionId: 1 }
        ),
      WorkflowTransitionConflictError
    );
    assert.equal((await workflowsOf(pipeline._id))[0].history.length, 0);
  }
);

test('simultaneous changes to one status write exactly one entry', { skip }, async (t) => {
  await useDatabase(t);
  const experiment = await createExperiment();
  const experiments = new ExperimentManager();

  const results = await Promise.allSettled(
    Array.from({ length: 12 }, () =>
      experiments.changeStatus({
        experimentId: experiment._id,
        status: ExperimentStatus.configuring,
      })
    )
  );

  // Each request either changed it, found it changed, or lost the conditional update.
  for (const result of results) {
    if (result.status === 'rejected') {
      assert.ok(result.reason instanceof WorkflowTransitionConflictError, String(result.reason));
    }
  }
  const workflows = await workflowsOf(experiment._id);
  assert.equal(workflows.length, 1);
  assert.equal(workflows[0].status, ExperimentStatus.configuring);
  assert.equal(workflows[0].history.length, 1);
});

test('a progress update replaces the value and adds no entry', { skip }, async (t) => {
  await useDatabase(t);
  const [pipeline] = await createPipelines(t);
  const manager = new PipelineManager();
  await manager.changeStatus({ pipelineId: pipeline._id, status: PipelineStatus.queued });
  await manager.changeStatus(
    { pipelineId: pipeline._id, status: PipelineStatus.running },
    { executionId: 1 }
  );
  await PipelineModel.updateOne({ _id: pipeline._id }, { $set: { executionId: 1 } });
  const report = (executionId: string, progress: number) =>
    PipelineBaseService.updatePipelineProgress({
      pipelineId: pipeline._id,
      executionId,
      progress,
      message: `step ${progress}`,
    });

  await report('1', 30);
  await report('1', 12.5);
  // A report of an execution that is no longer current changes nothing.
  await report('7', 99);

  const [workflow] = await workflowsOf(pipeline._id);
  assert.equal(workflow.status, PipelineStatus.running);
  assert.equal(workflow.progress, 12.5);
  assert.equal(workflow.history.length, 2);
  assert.equal((await PipelineModel.findById(pipeline._id).lean())?.statusMessage, 'step 12.5');

  // Completion sets 100 % in the same update as the status.
  await manager.changeStatus(
    { pipelineId: pipeline._id, status: PipelineStatus.completed },
    undefined,
    { executionId: 1 }
  );
  const [completed] = await workflowsOf(pipeline._id);
  assert.equal(completed.progress, 100);
  assert.equal(completed.history.length, 3);

  // An experiment's progress lives on its workflow too, and the API still returns it.
  const experiment = await createExperiment();
  const experiments = new ExperimentManager();
  await experiments.updateExperimentProgress({
    experimentId: experiment._id,
    progress: 64,
    message: 'Оптимізація',
  });
  const [experimentWorkflow] = await workflowsOf(experiment._id);
  assert.equal(experimentWorkflow.progress, 64);
  assert.deepEqual(experimentWorkflow.history, []);
  const stored = await ExperimentModel.findById(experiment._id).lean();
  assert.equal((stored as any).optimization.progress, undefined);
  const resolved = await new Experiments().optimization(stored!);
  assert.equal(resolved?.progress, 64);
  assert.equal(resolved?.history?.[0].message, 'Оптимізація');

  await assert.rejects(
    () => experiments.updateExperimentProgress({ experimentId: experiment._id, progress: 101 }),
    /від 0 до 100/
  );
  assert.equal((await workflowsOf(experiment._id))[0].progress, 64);
});

test('running again reuses the same workflow', { skip }, async (t) => {
  await useDatabase(t);
  const [pipeline] = await createPipelines(t);
  const manager = new PipelineManager();
  const [{ _id: workflowId }] = await workflowsOf(pipeline._id);

  // Run, stop, and run the same pipeline again.
  await manager.changeStatus({ pipelineId: pipeline._id, status: PipelineStatus.queued });
  await manager.changeStatus(
    { pipelineId: pipeline._id, status: PipelineStatus.running },
    { executionId: 1 }
  );
  await manager.changeStatus({ pipelineId: pipeline._id, status: PipelineStatus.idle });
  await manager.changeStatus({ pipelineId: pipeline._id, status: PipelineStatus.queued });

  const workflows = await workflowsOf(pipeline._id);
  assert.equal(workflows.length, 1);
  assert.equal(String(workflows[0]._id), String(workflowId));
  assert.deepEqual(
    workflows[0].history.map(({ nextStatus }) => nextStatus),
    ['queued', 'running', 'idle', 'queued']
  );
  assert.equal(workflows[0].progress, 0);

  // A completed experiment that is re-run is reopened on the same workflow.
  const experiment = await createExperiment();
  const experiments = new ExperimentManager();
  stub(
    t,
    experiments as unknown as Record<string, unknown>,
    'ensureExperimentFileReady',
    async () => undefined
  );
  const [{ _id: experimentWorkflowId }] = await workflowsOf(experiment._id);
  await WorkflowModel.updateOne(
    { instanceId: experiment._id },
    { $set: { status: ExperimentStatus.completed } }
  );
  await experiments.changeStatus({
    experimentId: experiment._id,
    status: ExperimentStatus.computing,
  });
  const reopened = await workflowsOf(experiment._id);
  assert.equal(reopened.length, 1);
  assert.equal(String(reopened[0]._id), String(experimentWorkflowId));
  assert.equal(reopened[0].status, ExperimentStatus.computing);
});

test('repeated and simultaneous creation never makes a second workflow', { skip }, async (t) => {
  await useDatabase(t);
  const experiment = await createExperiment();
  const manager = new WorkflowManager();

  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      manager.ensureWorkflow({ instanceId: experiment._id, type: WorkflowType.EXPERIMENT })
    )
  );
  assert.equal(new Set(results.map(({ _id }) => String(_id))).size, 1);
  assert.equal((await workflowsOf(experiment._id)).length, 1);

  // The index refuses a second one whoever writes it.
  await assert.rejects(
    () =>
      WorkflowModel.create({
        type: WorkflowType.EXPERIMENT,
        instanceId: experiment._id,
        status: ExperimentStatus.creating,
      }),
    { code: 11000 }
  );

  // A pipeline whose creator stopped before its workflow gets one on first read, once.
  const orphan = await PipelineModel.create({
    experimentId: new Types.ObjectId(),
    graphStructureId: new Types.ObjectId(),
    queue: ComputationQueue.local,
    pathNodeIds: [],
  });
  const reads = await Promise.all(
    Array.from({ length: 6 }, () =>
      manager.getWorkflow({ instanceId: orphan._id, type: WorkflowType.PIPELINE })
    )
  );
  assert.ok(reads.every(({ status }) => status === PipelineStatus.idle));
  assert.equal((await workflowsOf(orphan._id)).length, 1);

  // An id that is no experiment or pipeline gets none.
  await assert.rejects(
    () => manager.getWorkflow({ instanceId: new Types.ObjectId(), type: WorkflowType.PIPELINE }),
    /Робочий процес не знайдено/
  );
});
