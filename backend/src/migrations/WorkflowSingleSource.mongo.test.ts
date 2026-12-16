import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import mongoose, { Types } from 'mongoose';

import { PipelineStatus } from '../core/pipeline/enums';
import { PipelineModel } from '../core/pipeline/models/PipelineModel';
import { WorkflowType } from '../core/workflow/enums';
import { WorkflowModel } from '../core/workflow/model/WorkflowModel';
import { ExperimentStatus } from '../modules/experiments/classes/ExperimentStatus';
import { ExperimentModel } from '../modules/experiments/models/ExperimentModel';
import { workflowSingleSourceMigration } from './workflowSingleSourceMigration';

// Raw documents as older versions stored them; only a real MongoDB shows what the migration does.
const uri = process.env.MONGODB_TEST_URI;
const skip = uri ? false : 'MONGODB_TEST_URI is not set';

const useDatabase = async (t: TestContext) => {
  await mongoose.connect(uri!, { dbName: `workflow-migration-${process.pid}-${Date.now()}` });
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
};

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const seed = (status: string, minute: number) => ({
  previousStatus: status,
  createdAt: at(minute),
});
const step = (from: string, to: string, minute: number, message = `${from} -> ${to}`) => ({
  previousStatus: from,
  nextStatus: to,
  message,
  createdAt: at(minute),
});

const workflowOf = async (instanceId: Types.ObjectId) => {
  const workflows = await WorkflowModel.collection.find({ instanceId }).toArray();
  assert.equal(workflows.length, 1, `one workflow for ${instanceId}`);
  return workflows[0];
};
const transitions = (workflow: any) =>
  workflow.history.map(({ previousStatus, nextStatus }: any) => `${previousStatus}->${nextStatus}`);

test(
  'stored experiments and pipelines keep their state, progress and transitions',
  { skip },
  async (t) => {
    await useDatabase(t);
    const workflows = WorkflowModel.collection;
    // The indexes older versions built: a non-unique one under the new unique index's name, and
    // the unique index of re-run workflows.
    await workflows.createIndex({ instanceId: 1, type: 1 }, { name: 'instanceId_1_type_1' });
    await workflows.createIndex(
      { instanceId: 1 },
      { unique: true, partialFilterExpression: { rerun: true } }
    );

    // 1. A pipeline of the workflow era: progress and a mixed history on the pipeline, the
    //    transitions (after the seed entry) on its workflow.
    const current = new Types.ObjectId();
    await PipelineModel.collection.insertOne({
      _id: current,
      progress: 40,
      history: [
        { status: 'queued', message: 'Перехід у чергу', createdAt: at(1) },
        { status: 'running', message: 'Початок обчислення', createdAt: at(2) },
        { status: 'running', message: 'Зчитування файлу ЕЕГ', createdAt: at(3) },
      ],
    });
    await workflows.insertOne({
      type: WorkflowType.PIPELINE,
      instanceId: current,
      status: PipelineStatus.running,
      executionId: 1,
      rerun: true,
      history: [seed('idle', 0), step('idle', 'queued', 1), step('queued', 'running', 2)],
      createdAt: at(0),
    });

    // 2. A pipeline from before workflows: its own status (a removed one) and history.
    const legacy = new Types.ObjectId();
    await PipelineModel.collection.insertOne({
      _id: legacy,
      status: 'failed',
      progress: 10,
      history: [
        { status: 'queued', message: 'Перехід у чергу', createdAt: at(1) },
        { status: 'running', message: 'Початок обчислення', createdAt: at(2) },
        { message: 'Зчитування файлу ЕЕГ', createdAt: at(3) },
        { status: 'running', message: 'Файл ЕЕГ зчитано', createdAt: at(4) },
        { status: 'failed', message: 'Помилка', createdAt: at(5) },
      ],
    });

    // 3. An experiment with two workflows: the older one has early transitions, the newer one was
    //    the one in use.
    const duplicated = new Types.ObjectId();
    await ExperimentModel.collection.insertOne({
      _id: duplicated,
      name: 'duplicated',
      optimization: { progress: 70, status: 'optimizing', history: [] },
    });
    await workflows.insertMany([
      {
        type: WorkflowType.EXPERIMENT,
        instanceId: duplicated,
        status: ExperimentStatus.configuring,
        history: [seed('creating', 0), step('creating', 'configuring', 1)],
        createdAt: at(0),
      },
      {
        type: WorkflowType.EXPERIMENT,
        instanceId: duplicated,
        status: ExperimentStatus.optimization,
        history: [
          seed('creating', 2),
          step('creating', 'configuring', 3),
          step('configuring', 'computing', 4),
          step('computing', 'optimization', 5),
        ],
        createdAt: at(2),
      },
    ]);

    // 4. An experiment from before workflows, with its status on itself.
    const old = new Types.ObjectId();
    await ExperimentModel.collection.insertOne({
      _id: old,
      name: 'old',
      status: 'computing',
      optimization: { progress: 55 },
    });

    // 5. An experiment that was only created: its workflow holds just the seed entry.
    const fresh = new Types.ObjectId();
    await ExperimentModel.collection.insertOne({ _id: fresh, name: 'fresh' });
    await workflows.insertOne({
      type: WorkflowType.EXPERIMENT,
      instanceId: fresh,
      status: ExperimentStatus.creating,
      history: [seed('creating', 0)],
      createdAt: at(0),
    });

    assert.ok((await workflowSingleSourceMigration.run()) > 0);

    const currentWorkflow = await workflowOf(current);
    assert.equal(currentWorkflow.status, PipelineStatus.running);
    assert.equal(currentWorkflow.executionId, 1);
    assert.equal(currentWorkflow.progress, 40);
    assert.equal(currentWorkflow.rerun, undefined);
    assert.deepEqual(transitions(currentWorkflow), ['idle->queued', 'queued->running']);

    const legacyWorkflow = await workflowOf(legacy);
    assert.equal(legacyWorkflow.type, WorkflowType.PIPELINE);
    assert.equal(legacyWorkflow.status, PipelineStatus.idle);
    assert.equal(legacyWorkflow.progress, 10);
    assert.deepEqual(transitions(legacyWorkflow), [
      'idle->queued',
      'queued->running',
      'running->idle',
    ]);
    assert.deepEqual(
      legacyWorkflow.history.map(({ message, createdAt }: any) => [message, createdAt]),
      [
        ['Перехід у чергу', at(1)],
        ['Початок обчислення', at(2)],
        ['Помилка', at(5)],
      ]
    );

    const merged = await workflowOf(duplicated);
    assert.equal(merged.status, ExperimentStatus.optimization);
    assert.equal(merged.progress, 70);
    assert.deepEqual(transitions(merged), [
      'creating->configuring',
      'creating->configuring',
      'configuring->computing',
      'computing->optimization',
    ]);

    const oldWorkflow = await workflowOf(old);
    assert.equal(oldWorkflow.status, ExperimentStatus.computing);
    assert.equal(oldWorkflow.progress, 55);
    assert.deepEqual(oldWorkflow.history, []);

    const freshWorkflow = await workflowOf(fresh);
    assert.equal(freshWorkflow.status, ExperimentStatus.creating);
    assert.equal(freshWorkflow.progress, 0);
    assert.deepEqual(freshWorkflow.history, []);

    // The workflow is the only store now.
    for (const pipeline of await PipelineModel.collection.find().toArray()) {
      assert.deepEqual(
        [pipeline.status, pipeline.progress, pipeline.history],
        [undefined, undefined, undefined]
      );
    }
    for (const experiment of await ExperimentModel.collection.find().toArray()) {
      assert.equal(experiment.status, undefined);
      assert.equal(experiment.optimization?.progress, undefined);
    }
    const duplicatedExperiment = await ExperimentModel.collection.findOne({ _id: duplicated });
    assert.equal(duplicatedExperiment?.optimization?.status, 'optimizing');

    // One workflow per instance from now on, and the re-run index is gone.
    const indexes = await workflows.indexes();
    const unique = indexes.find((index) => index.name === 'instanceId_1_type_1');
    assert.equal(unique?.unique, true);
    assert.equal(
      indexes.some((index) => index.name === 'instanceId_1'),
      false
    );
    await assert.rejects(
      () =>
        workflows.insertOne({
          type: WorkflowType.EXPERIMENT,
          instanceId: fresh,
          status: ExperimentStatus.creating,
        }),
      { code: 11000 }
    );

    // A migration that crashed is run again: a second run changes nothing.
    const snapshot = await workflows.find().sort({ instanceId: 1 }).toArray();
    assert.equal(await workflowSingleSourceMigration.run(), 0);
    assert.deepEqual(await workflows.find().sort({ instanceId: 1 }).toArray(), snapshot);
  }
);

test('the migration runs on an empty database', { skip }, async (t) => {
  await useDatabase(t);

  assert.equal(await workflowSingleSourceMigration.run(), 0);

  const unique = (await WorkflowModel.collection.indexes()).find(
    (index) => index.name === 'instanceId_1_type_1'
  );
  assert.equal(unique?.unique, true);
});
