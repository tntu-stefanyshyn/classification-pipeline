import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Types } from 'mongoose';

import { ComputationQueue } from '../../../modules/computations/classes/ComputationQueue';
import { PipelineStatus } from '../enums';
import { PipelineModel } from '../models/PipelineModel';
import { createExecResult, stub } from '../../../test/testUtils';
import { PipelineManager } from './PipelineManager';
import { WorkflowType } from '../../workflow/enums';
import { config } from '../../../config/config';

test('PipelineManager.generatePipelinesFromGraphStructure creates pipelines for every path and queue', async (t) => {
  const manager = new PipelineManager();
  const experimentId = new Types.ObjectId().toHexString();
  const rootA = new Types.ObjectId().toHexString();
  const leafA = new Types.ObjectId().toHexString();
  const rootB = new Types.ObjectId().toHexString();
  const createCalls: any[][] = [];
  const workflowCreates: any[] = [];
  const autoQueueCalls: any[] = [];

  stub(t, manager as unknown as Record<string, unknown>, 'graphManager', {
    getByExperimentId: async () => ({
      _id: new Types.ObjectId(),
      settings: {
        queues: [ComputationQueue.local, ComputationQueue.cloud],
      },
      nodes: [
        { _id: rootA, parentId: undefined },
        { _id: leafA, parentId: rootA },
        { _id: rootB, parentId: undefined },
      ],
    }),
  } as any);
  stub(
    t,
    PipelineModel as unknown as Record<string, unknown>,
    'create',
    async (payloads: any[]) => {
      createCalls.push(payloads);
      return payloads.map((payload) => ({
        _id: new Types.ObjectId(),
        ...payload,
      }));
    }
  );
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    ensureWorkflow: async (payload: any) => {
      workflowCreates.push(payload);
      return payload;
    },
  } as any);
  stub(t, manager as unknown as Record<string, unknown>, 'changeStatus', async (payload: any) => {
    autoQueueCalls.push(payload);
    return true;
  });

  const pipelines = await manager.generatePipelinesFromGraphStructure(experimentId);

  assert.equal(pipelines.length, 4);
  assert.equal(createCalls.length, 2);
  assert.deepEqual(
    createCalls.map((payloads) => payloads.length),
    [2, 2]
  );
  assert.equal(workflowCreates.length, 4);
  // One workflow per pipeline, in the pipeline's initial state (see WorkflowManager.ensureWorkflow).
  assert.deepEqual(
    workflowCreates.map((entry) => [String(entry.instanceId), entry.type]),
    pipelines.map((pipeline) => [String(pipeline._id), WorkflowType.PIPELINE])
  );
  assert.equal(autoQueueCalls.length, 2);
  assert.ok(autoQueueCalls.every((entry) => entry.status === PipelineStatus.queued));
});

test('PipelineManager.generatePipelinesFromGraphStructure keeps cloud pipelines for backend docker worker', async (t) => {
  const originalCloudWorkerEnabled = config.computations.cloudWorkerEnabled;
  const originalLocalWorkerEnabled = config.computations.localWorkerEnabled;
  config.computations.cloudWorkerEnabled = false;
  config.computations.localWorkerEnabled = true;
  t.after(() => {
    config.computations.cloudWorkerEnabled = originalCloudWorkerEnabled;
    config.computations.localWorkerEnabled = originalLocalWorkerEnabled;
  });

  const manager = new PipelineManager();
  const experimentId = new Types.ObjectId().toHexString();
  const rootId = new Types.ObjectId().toHexString();
  const leafId = new Types.ObjectId().toHexString();
  const autoQueueCalls: any[] = [];

  stub(t, manager as unknown as Record<string, unknown>, 'graphManager', {
    getByExperimentId: async () => ({
      _id: new Types.ObjectId(),
      settings: {
        queues: [ComputationQueue.local, ComputationQueue.cloud],
      },
      nodes: [
        { _id: rootId, parentId: undefined },
        { _id: leafId, parentId: rootId },
      ],
    }),
  } as any);
  stub(t, PipelineModel as unknown as Record<string, unknown>, 'create', async (payloads: any[]) =>
    payloads.map((payload) => ({
      _id: new Types.ObjectId(),
      ...payload,
    }))
  );
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    ensureWorkflow: async (payload: any) => payload,
  } as any);
  stub(t, manager as unknown as Record<string, unknown>, 'changeStatus', async (payload: any) => {
    autoQueueCalls.push(payload);
    return true;
  });

  const pipelines = await manager.generatePipelinesFromGraphStructure(experimentId);
  const cloudPipelineIds = pipelines
    .filter((pipeline) => pipeline.queue === ComputationQueue.cloud)
    .map((pipeline) => pipeline._id);

  assert.ok(pipelines.length > 0);
  assert.equal(
    pipelines.some((pipeline) => pipeline.queue === ComputationQueue.cloud),
    true
  );
  assert.deepEqual(
    autoQueueCalls.map((entry) => entry.pipelineId),
    cloudPipelineIds
  );
  assert.ok(autoQueueCalls.every((entry) => entry.status === PipelineStatus.queued));
});

test('PipelineManager.changeStatus uses default log messages', async (t) => {
  const manager = new PipelineManager();
  const workflowCalls: any[] = [];
  const updateCalls: any[] = [];

  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      workflowCalls.push(payload);
      return true;
    },
  } as any);
  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', (...args: any[]) => {
    updateCalls.push(args);
    return createExecResult();
  });

  await manager.changeStatus({
    pipelineId: new Types.ObjectId(),
    status: PipelineStatus.queued,
  } as any);

  assert.equal(workflowCalls[0].message, 'Перехід у чергу');
  // Progress is reset in the same workflow update as the status; the pipeline has no history.
  assert.equal(workflowCalls[0].fields.progress, 0);
  assert.equal(typeof workflowCalls[0].fields.admissionId, 'string');
  assert.equal(updateCalls.length, 0);
});

test('PipelineManager.changeStatus trims custom history messages', async (t) => {
  const manager = new PipelineManager();
  const workflowCalls: any[] = [];
  const updateCalls: any[] = [];

  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      workflowCalls.push(payload);
      return true;
    },
  } as any);
  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', (...args: any[]) => {
    updateCalls.push(args);
    return createExecResult();
  });

  await manager.changeStatus({
    pipelineId: new Types.ObjectId(),
    status: PipelineStatus.idle,
    message: '  Stopped by user  ',
  } as any);

  assert.equal(workflowCalls[0].message, 'Stopped by user');
  assert.deepEqual(workflowCalls[0].fields, { progress: 0 });
  assert.equal(updateCalls.length, 0);
});

test('PipelineManager.changeStatus executes running to completed side effects', async (t) => {
  const manager = new PipelineManager();
  const updateCalls: any[] = [];
  const pipelineId = new Types.ObjectId();

  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', (...args: any[]) => {
    updateCalls.push(args);
    return createExecResult();
  });
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      const transition = payload.transitions.find(
        (entry: any) =>
          entry.from === PipelineStatus.running && entry.to === PipelineStatus.completed
      );
      await transition.sideEffect({ instanceId: payload.instanceId, executionId: 3 });
      return true;
    },
  } as any);

  await manager.changeStatus({
    pipelineId,
    status: PipelineStatus.completed,
  } as any);

  assert.deepEqual(updateCalls[0], [
    { _id: pipelineId, executionId: 3 },
    { $set: { statusMessage: 'Завершено' } },
  ]);
});

test('PipelineManager.changeStatus executes idle to queued side effects', async (t) => {
  const manager = new PipelineManager();
  const updateCalls: any[] = [];
  const pipelineId = new Types.ObjectId();

  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', (...args: any[]) => {
    updateCalls.push(args);
    return createExecResult();
  });
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      const transition = payload.transitions.find(
        (entry: any) => entry.from === PipelineStatus.idle && entry.to === PipelineStatus.queued
      );
      await transition.sideEffect({ instanceId: payload.instanceId });
      return true;
    },
  } as any);

  await manager.changeStatus({
    pipelineId,
    status: PipelineStatus.queued,
  } as any);

  assert.deepEqual(updateCalls[0], [
    { _id: pipelineId, executionId: null },
    {
      $set: {
        statusMessage: 'В черзі',
        priority: 0,
      },
      $unset: { machineInfo: '', cloudJobId: '' },
    },
  ]);
});

test('PipelineManager.changeStatus executes queued to running side effects', async (t) => {
  const manager = new PipelineManager();
  const updateCalls: any[] = [];
  const pipelineId = new Types.ObjectId();

  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', (...args: any[]) => {
    updateCalls.push(args);
    return createExecResult();
  });
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      const transition = payload.transitions.find(
        (entry: any) => entry.from === PipelineStatus.queued && entry.to === PipelineStatus.running
      );
      await transition.sideEffect({ instanceId: payload.instanceId, executionId: 3 });
      return true;
    },
  } as any);

  await manager.changeStatus({
    pipelineId,
    status: PipelineStatus.running,
  } as any);

  assert.deepEqual(updateCalls[0], [
    { _id: pipelineId, executionId: 3 },
    { $set: { statusMessage: 'Обчислення' } },
  ]);
});

test('PipelineManager.changeStatus executes idle transition reset side effects', async (t) => {
  const manager = new PipelineManager();
  const updateCalls: any[] = [];
  const pipelineId = new Types.ObjectId();

  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', (...args: any[]) => {
    updateCalls.push(args);
    return createExecResult();
  });
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      const transition = payload.transitions.find(
        (entry: any) => entry.from === PipelineStatus.running && entry.to === PipelineStatus.idle
      );
      await transition.sideEffect({ instanceId: payload.instanceId, executionId: 3 });
      return true;
    },
  } as any);

  await manager.changeStatus({
    pipelineId,
    status: PipelineStatus.idle,
  } as any);

  assert.deepEqual(updateCalls[0], [
    { _id: pipelineId, executionId: 3 },
    { $unset: { machineInfo: '', statusMessage: '' } },
  ]);
});

test('PipelineManager.changeStatus moves a queued run back to idle', async (t) => {
  const manager = new PipelineManager();
  const updateCalls: any[] = [];
  const pipelineId = new Types.ObjectId();

  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', (...args: any[]) => {
    updateCalls.push(args);
    return createExecResult();
  });
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      const transition = payload.transitions.find(
        (entry: any) => entry.from === PipelineStatus.queued && entry.to === PipelineStatus.idle
      );
      assert.ok(transition, 'queued -> idle transition exists');
      await transition.sideEffect({ instanceId: payload.instanceId });
      return true;
    },
  } as any);

  await manager.changeStatus({ pipelineId, status: PipelineStatus.idle } as any);

  assert.deepEqual(updateCalls[0], [
    { _id: pipelineId, executionId: null },
    { $unset: { machineInfo: '', cloudJobId: '', statusMessage: '' } },
  ]);
});

test('PipelineManager.changeStatusFromApi never ends a running execution', async (t) => {
  const manager = new PipelineManager();
  const transitionSets: any[] = [];

  stub(t, PipelineModel as unknown as Record<string, unknown>, 'updateOne', () =>
    createExecResult()
  );
  stub(t, manager as unknown as Record<string, unknown>, 'workflowManager', {
    changeStatus: async (payload: any) => {
      transitionSets.push(payload.transitions.map((entry: any) => `${entry.from}->${entry.to}`));
      return true;
    },
  } as any);

  await manager.changeStatusFromApi({
    pipelineId: new Types.ObjectId(),
    status: PipelineStatus.idle,
  });

  assert.deepEqual(transitionSets, [['idle->queued', 'queued->idle', 'queued->running']]);
});
