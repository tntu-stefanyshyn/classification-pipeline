import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Types } from 'mongoose';

import { ExperimentStatus } from '../../modules/experiments/classes/ExperimentStatus';
import { PipelineStatus } from '../pipeline/enums';
import { Workflow } from './classes/Workflow';
import { WorkflowHistoryItem } from './classes/WorkflowHistoryItem';
import { workflowStatusEnum, WorkflowType } from './enums';
import { WorkflowModel, workflowsCollectionName } from './model/WorkflowModel';
import { stub } from '../../test/testUtils';
import { WorkflowManager } from './services/WorkflowManager';

test('core workflow classes and enums keep assigned values', async () => {
  const workflow = new Workflow();
  const historyItem = new WorkflowHistoryItem();
  const now = new Date();

  workflow._id = new Types.ObjectId();
  workflow.type = WorkflowType.PIPELINE;
  workflow.instanceId = new Types.ObjectId();
  workflow.status = PipelineStatus.running;
  workflow.progress = 0;
  workflow.history = [];
  workflow.createdAt = now;

  historyItem.previousStatus = ExperimentStatus.creating;
  historyItem.nextStatus = ExperimentStatus.configuring;
  historyItem.message = 'Transition';
  historyItem.createdAt = now;

  assert.ok(workflowStatusEnum.includes(ExperimentStatus.completed));
  assert.ok(workflowStatusEnum.includes(PipelineStatus.completed));
  assert.equal(workflowsCollectionName, 'workflows');
  assert.equal(WorkflowModel.modelName, 'Workflow');
  assert.equal(workflow.type, WorkflowType.PIPELINE);
  assert.equal(historyItem.nextStatus, ExperimentStatus.configuring);
});

test('WorkflowManager.getWorkflow forwards filters to the model query', async (t) => {
  const manager = new WorkflowManager();
  const sortCalls: any[] = [];
  const expected = { _id: new Types.ObjectId(), status: PipelineStatus.idle };

  stub(t, WorkflowModel as unknown as Record<string, unknown>, 'findOne', (query: any) => {
    assert.deepEqual(query, {
      instanceId: 'pipeline-1',
      status: PipelineStatus.idle,
      type: WorkflowType.PIPELINE,
    });
    return {
      sort(sortBy: any) {
        sortCalls.push(sortBy);
        return {
          lean: async () => expected,
        };
      },
    };
  });

  const result = await manager.getWorkflow({
    instanceId: 'pipeline-1',
    status: PipelineStatus.idle,
    type: WorkflowType.PIPELINE,
  });

  assert.equal(result, expected);
  assert.deepEqual(sortCalls, [{ createdAt: -1 }]);
});

test('WorkflowManager.getWorkflow rejects missing workflows', async (t) => {
  const manager = new WorkflowManager();

  stub(t, WorkflowModel as unknown as Record<string, unknown>, 'findOne', () => ({
    sort: () => ({
      lean: async () => null,
    }),
  }));

  await assert.rejects(
    () => manager.getWorkflow({ type: WorkflowType.EXPERIMENT }),
    /Робочий процес не знайдено/
  );
});

test('WorkflowManager.ensureWorkflow inserts the initial state only when missing', async (t) => {
  const manager = new WorkflowManager();
  const calls: any[] = [];
  const instanceId = new Types.ObjectId();
  const stored = { _id: new Types.ObjectId(), status: PipelineStatus.idle };

  stub(
    t,
    WorkflowModel as unknown as Record<string, unknown>,
    'findOneAndUpdate',
    (...args: any[]) => {
      calls.push(args);
      return { lean: async () => stored };
    }
  );

  for (const type of [WorkflowType.EXPERIMENT, WorkflowType.PIPELINE]) {
    assert.equal(await manager.ensureWorkflow({ instanceId, type }), stored);
  }

  assert.deepEqual(
    calls.map(([filter, update, options]) => ({ filter, update, options })),
    [
      {
        filter: { instanceId, type: WorkflowType.EXPERIMENT },
        update: {
          $setOnInsert: { status: ExperimentStatus.creating, progress: 0, history: [] },
        },
        options: { upsert: true, returnDocument: 'after', setDefaultsOnInsert: false },
      },
      {
        filter: { instanceId, type: WorkflowType.PIPELINE },
        update: { $setOnInsert: { status: PipelineStatus.idle, progress: 0, history: [] } },
        options: { upsert: true, returnDocument: 'after', setDefaultsOnInsert: false },
      },
    ]
  );
});

test('WorkflowManager.ensureWorkflow returns the workflow a simultaneous call inserted', async (t) => {
  const manager = new WorkflowManager();
  const winner = { _id: new Types.ObjectId(), status: ExperimentStatus.creating };

  stub(t, WorkflowModel as unknown as Record<string, unknown>, 'findOneAndUpdate', () => ({
    lean: async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    },
  }));
  stub(t, WorkflowModel as unknown as Record<string, unknown>, 'findOne', () => ({
    lean: async () => winner,
  }));

  assert.equal(
    await manager.ensureWorkflow({
      instanceId: new Types.ObjectId(),
      type: WorkflowType.EXPERIMENT,
    }),
    winner
  );
});

test('WorkflowManager.updateProgress replaces the progress and leaves the history', async (t) => {
  const manager = new WorkflowManager();
  const calls: any[] = [];
  const instanceId = new Types.ObjectId();

  stub(
    t,
    WorkflowModel as unknown as Record<string, unknown>,
    'updateOne',
    async (...args: any[]) => {
      calls.push(args);
      return { matchedCount: 1 };
    }
  );

  assert.equal(
    await manager.updateProgress({
      type: WorkflowType.PIPELINE,
      instanceId,
      progress: 42.5,
      expected: { executionId: 3, status: PipelineStatus.running },
    }),
    true
  );
  assert.deepEqual(calls, [
    [
      { executionId: 3, status: PipelineStatus.running, instanceId, type: WorkflowType.PIPELINE },
      { $set: { progress: 42.5 } },
    ],
  ]);

  for (const progress of [-1, 100.5, Number.NaN]) {
    await assert.rejects(
      () => manager.updateProgress({ type: WorkflowType.EXPERIMENT, instanceId, progress }),
      /від 0 до 100/
    );
  }
  assert.equal(calls.length, 1);
});
