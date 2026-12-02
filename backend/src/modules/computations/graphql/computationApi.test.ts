import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Types } from 'mongoose';
import { PipelineModel } from '../../../core/pipeline/models/PipelineModel';

import { buildGraphqlSchema, executeGraphql, toPlainValue } from '../../../test/graphqlTestUtils';
import { stub } from '../../../test/testUtils';
import { AuthFlow } from '../../auth/services/AuthFlow';
import { ExperimentAccess } from '../../experiments/services/ExperimentAccess';
import { ComputationManager } from '../services/ComputationManager';
import { ComputationResolver } from './computation';

test('pipeline result retains selected parameters when cast for MongoDB storage', () => {
  const selection = JSON.stringify({
    method: 'optuna.TPESampler',
    folds: [
      {
        configuration: {
          path: [{ technology: 'PCA', settings: [{ key: 'n_components', value: '2' }] }],
        },
      },
    ],
  });
  const pipeline = new PipelineModel({
    computingResult: {
      accuracyScores: [0.9],
      f1Scores: [0.9],
      rocAucScores: [0.9],
      sampleCount: 40,
      duration: 3,
      channelNames: ['a', 'b'],
      hyperparameterSearch: selection,
    },
  });
  assert.equal(pipeline.toObject().computingResult?.hyperparameterSearch, selection);
});

test('Computation GraphQL executes optimization and run lifecycle mutations', async (t) => {
  const schema = buildGraphqlSchema([ComputationResolver]);
  const experimentId = new Types.ObjectId().toHexString();
  const runId = new Types.ObjectId().toHexString();
  const calls: any[] = [];

  // The caller rules have their own suite in computationAuth.test.ts.
  stub(
    t,
    AuthFlow.prototype as unknown as Record<string, unknown>,
    'requireService',
    () => undefined
  );
  stub(t, AuthFlow.prototype as unknown as Record<string, unknown>, 'me', async () => ({
    _id: new Types.ObjectId(),
  }));
  stub(
    t,
    ExperimentAccess.prototype as unknown as Record<string, unknown>,
    'assertExperimentOwner',
    async () => undefined
  );
  stub(
    t,
    ExperimentAccess.prototype as unknown as Record<string, unknown>,
    'assertPipelineOwner',
    async () => undefined
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'optimize',
    async (...args: any[]) => {
      calls.push(['optimize', ...args]);
      return { runId, pathNodeIds: ['node-1', 'node-2'], score: 0.93 };
    }
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'enqueueRuns',
    async (...args: any[]) => {
      calls.push(['enqueueRuns', ...args]);
      return undefined;
    }
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'queueRunsByIds',
    async (...args: any[]) => {
      calls.push(['queueRunsByIds', ...args]);
      return [{ _id: runId }];
    }
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'stopRun',
    async (...args: any[]) => {
      calls.push(['stopRun', ...args]);
      return { _id: runId, queue: 'local' };
    }
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'claimNextRun',
    async (...args: any[]) => {
      calls.push(['claimNextRun', ...args]);
      return {
        _id: runId,
        queue: 'local',
        machineInfo: { hostname: 'node-1' },
      };
    }
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'pauseExperimentRuns',
    async (...args: any[]) => {
      calls.push(['pauseExperimentRuns', ...args]);
      return [{ _id: runId }];
    }
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'resumeExperimentRuns',
    async (...args: any[]) => {
      calls.push(['resumeExperimentRuns', ...args]);
      return [{ _id: runId }];
    }
  );
  stub(
    t,
    ComputationManager.prototype as unknown as Record<string, unknown>,
    'completePipeline',
    async (...args: any[]) => {
      calls.push(['completePipeline', ...args]);
      return true;
    }
  );

  const optimizeResult = await executeGraphql(
    schema,
    `
      query Optimize($experimentId: ID!) {
        optimizeExperimentRuns(experimentId: $experimentId) {
          runId
          pathNodeIds
          score
        }
      }
    `,
    {
      variables: { experimentId },
    }
  );
  const mutationResult = await executeGraphql(
    schema,
    `
      mutation Computations(
        $enqueue: EnqueueExperimentRunsInput!
        $stop: StopExperimentRunInput!
        $queue: ComputationQueue!
        $machineInfo: PipelineMachineInfoInput
        $experimentId: ID!
        $runs: [ConfirmedRunInput!]!
        $complete: CompletePipelineInput!
      ) {
        enqueueExperimentRuns(input: $enqueue)
        queueExperimentRuns(experimentId: $experimentId, queue: $queue, runs: $runs) {
          _id
        }
        stopExperimentRun(input: $stop) {
          _id
          queue
        }
        claimExperimentRun(queue: $queue, machineInfo: $machineInfo) {
          _id
          queue
          machineInfo {
            hostname
          }
        }
        pauseExperimentRuns(experimentId: $experimentId, runs: $runs) {
          _id
        }
        resumeExperimentRuns(experimentId: $experimentId) {
          _id
        }
        completePipeline(input: $complete)
      }
    `,
    {
      variables: {
        enqueue: {
          experimentId,
          queue: 'local',
          runAll: true,
          rerun: false,
        },
        stop: { runId },
        queue: 'local',
        machineInfo: {
          hostname: 'node-1',
          platform: 'linux',
          cores: 8,
          memoryGb: 16,
        },
        experimentId,
        runs: [{ pipelineId: runId, executionId: '3', status: 'running' }],
        complete: {
          pipelineId: runId,
          executionId: '4',
          payload: {
            accuracyScores: [0.9],
            f1Scores: [0.8],
            rocAucScores: [0.95],
            optimizationIntermediateScores: [0.1],
            sampleCount: 12,
            duration: 5.5,
            cvDuration: 4.5,
            completedFoldCount: 2,
            confusionMatrixes: [
              [
                [1, 0],
                [0, 1],
              ],
            ],
            channelNames: ['A'],
            predictionSampleCounts: [12],
            predictionSampleCount: 12,
            predictionDataPercent: 20,
            eegProcessing: '{"code_sha256":"test-source"}',
            hyperparameterSearch:
              '{"method":"optuna.TPESampler","folds":[{"parameters":{"1:svm.c":2.5}}]}',
          },
        },
      },
    }
  );

  assert.equal(optimizeResult.errors, undefined);
  assert.deepEqual(toPlainValue(optimizeResult.data), {
    optimizeExperimentRuns: {
      runId,
      pathNodeIds: ['node-1', 'node-2'],
      score: 0.93,
    },
  });
  assert.equal(mutationResult.errors, undefined);
  assert.deepEqual(toPlainValue(mutationResult.data), {
    enqueueExperimentRuns: true,
    queueExperimentRuns: [{ _id: runId }],
    stopExperimentRun: {
      _id: runId,
      queue: 'local',
    },
    claimExperimentRun: {
      _id: runId,
      queue: 'local',
      machineInfo: {
        hostname: 'node-1',
      },
    },
    pauseExperimentRuns: [{ _id: runId }],
    resumeExperimentRuns: [{ _id: runId }],
    completePipeline: true,
  });
  assert.deepEqual(toPlainValue(calls), [
    ['optimize', experimentId],
    ['enqueueRuns', { experimentId, queue: 'local', runAll: true, rerun: false }],
    [
      'queueRunsByIds',
      experimentId,
      'local',
      [{ pipelineId: runId, executionId: '3', status: 'running' }],
    ],
    ['stopRun', runId],
    [
      'claimNextRun',
      'local',
      {
        hostname: 'node-1',
        platform: 'linux',
        cores: 8,
        memoryGb: 16,
      },
    ],
    [
      'pauseExperimentRuns',
      experimentId,
      null,
      [{ pipelineId: runId, executionId: '3', status: 'running' }],
    ],
    ['resumeExperimentRuns', experimentId],
    [
      'completePipeline',
      {
        pipelineId: runId,
        executionId: '4',
        payload: {
          accuracyScores: [0.9],
          f1Scores: [0.8],
          rocAucScores: [0.95],
          optimizationIntermediateScores: [0.1],
          sampleCount: 12,
          duration: 5.5,
          cvDuration: 4.5,
          completedFoldCount: 2,
          confusionMatrixes: [
            [
              [1, 0],
              [0, 1],
            ],
          ],
          channelNames: ['A'],
          predictionSampleCounts: [12],
          predictionSampleCount: 12,
          predictionDataPercent: 20,
          eegProcessing: '{"code_sha256":"test-source"}',
          hyperparameterSearch:
            '{"method":"optuna.TPESampler","folds":[{"parameters":{"1:svm.c":2.5}}]}',
        },
      },
    ],
  ]);
});

test('execution reports require an executionId in the GraphQL contract', async () => {
  const schema = buildGraphqlSchema([ComputationResolver]);

  const result = await executeGraphql(
    schema,
    `
      mutation Fail($input: FailExperimentRunInput!) {
        failExperimentRun(input: $input) {
          _id
        }
      }
    `,
    { variables: { input: { runId: new Types.ObjectId().toHexString() } } }
  );

  assert.match(String(result.errors?.[0]?.message), /executionId/);
});
