import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { LocalBackendComputationWorker } from './services/LocalBackendComputationWorker';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import os from 'node:os';
import { CloudComputationWorker } from './services/CloudComputationWorker';
import { ComputationManager } from './services/ComputationManager';
import { ComputationQueue } from './classes/ComputationQueue';
import { PipelineModel } from '../../core/pipeline';
import { stub } from '../../test/testUtils';

test('cloud dispatcher never supplies its own host to a claim', async (t) => {
  const worker = new CloudComputationWorker() as any;
  stub(t, os as any, 'hostname', () => 'submission-server');
  stub(t, os as any, 'cpus', () => [{ model: 'submission CPU' }]);
  stub(t, os as any, 'totalmem', () => 4 * 1024 ** 3);
  worker.pollMs = 0;
  worker.reconcileRuns = async () => undefined;
  let claimedInfo: unknown = 'not called';
  worker.manager = {
    claimNextRun: async (queue: unknown, info: unknown) => {
      worker.stopping = true;
      assert.equal(queue, ComputationQueue.cloud);
      claimedInfo = info;
    },
  };
  await worker.loop();
  assert.equal(claimedInfo, undefined);
});

test('metadata normalization preserves GPU zero and separates container limits', () => {
  const manager = new ComputationManager() as any;
  const info = manager.normalizeMachineInfo(ComputationQueue.cloud, {
    instanceType: ' g5.2xlarge ',
    gpuCount: 0,
    cores: 8,
    memoryGb: 32,
    containerVcpus: 1.5,
    containerMemoryGb: 3.25,
  });
  assert.equal(info.instanceType, 'g5.2xlarge');
  assert.equal(info.gpuCount, 0);
  assert.equal(info.cores, 8);
  assert.equal(info.memoryGb, 32);
  assert.equal(info.containerVcpus, 1.5);
  assert.equal(info.containerMemoryGb, 3.25);
  for (const gpuCount of [-1, 1.5, Infinity, undefined, null]) {
    assert.equal(
      manager.normalizeMachineInfo(ComputationQueue.cloud, { gpuCount }).gpuCount,
      undefined
    );
  }
  assert.equal(manager.normalizeMachineInfo(ComputationQueue.cloud, { gpuCount: 2 }).gpuCount, 2);
});

test('Mongo casting retains nullable executor fields and supports old records', () => {
  const info = new PipelineModel({
    machineInfo: {
      instanceType: 'g5.xlarge',
      gpuCount: 0,
      containerVcpus: 0.5,
      containerMemoryGb: 1,
    },
  }).toObject().machineInfo as any;
  assert.equal(info.instanceType, 'g5.xlarge');
  assert.equal(info.gpuCount, 0);
  assert.equal(info.containerVcpus, 0.5);
  assert.equal(info.containerMemoryGb, 1);
  const legacy = new PipelineModel({ machineInfo: { hostname: 'old-host' } }).toObject()
    .machineInfo as any;
  assert.equal(legacy.hostname, 'old-host');
  assert.equal(legacy.gpuCount, undefined);
});

test('backend Docker executor is told it serves cloud so it reports its own metadata', async (t) => {
  const worker = new LocalBackendComputationWorker() as any;
  let payload: unknown;
  stub(t, childProcess as any, 'spawn', (_command: string, args: string[]) => {
    const environment = args.find((value) => value.startsWith('COMPUTE_PAYLOAD_JSON='))!;
    payload = JSON.parse(environment.slice('COMPUTE_PAYLOAD_JSON='.length));
    const process = new EventEmitter() as any;
    process.stdout = new EventEmitter();
    process.stderr = new EventEmitter();
    setImmediate(() => process.emit('close', 0));
    return process;
  });
  await worker.runComputeContainer('test-run', 7);
  assert.deepEqual(payload, { pipelineId: 'test-run', executionId: '7', queue: 'cloud' });
});
