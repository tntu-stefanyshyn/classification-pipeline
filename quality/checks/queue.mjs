import { Api } from '../lib/api.mjs';
import {
  claimLocalRun,
  createConfiguredExperiment,
  newLabel,
  registerAccount,
  startComputing,
  uploadDataset,
  waitForServer,
} from '../lib/experiments.mjs';
import {
  log,
  readOptions,
  requireServer,
  requireServiceToken,
  sleep,
  toPositiveInteger,
} from '../lib/options.mjs';
import { assertFree, checkRow, evidencePath, saveRecord } from '../lib/records.mjs';
import { addSecret } from '../lib/redact.mjs';
import { createResult } from '../lib/synthetic.mjs';

/** Compares the queued runs with the claims: which were handed out once, repeatedly or never. */
export const countClaims = (queued, claims) => {
  const times = new Map(queued.map((id) => [id, 0]));
  for (const { runId } of claims) times.set(runId, (times.get(runId) ?? 0) + 1);
  const values = queued.map((id) => times.get(id));
  return {
    added: queued.length,
    claimedOnce: values.filter((count) => count === 1).length,
    duplicated: values.filter((count) => count > 1).length,
    lost: values.filter((count) => count === 0).length,
  };
};

export const queue = async (argv) => {
  const options = readOptions(argv, {
    experiments: { type: 'string' },
    workers: { type: 'string' },
    timeout: { type: 'string' },
  });
  const server = requireServer(options);
  const token = requireServiceToken(options);
  addSecret(token);
  const experiments = toPositiveInteger(options.experiments, options.trial ? 1 : 4, 'experiments');
  const workers = toPositiveInteger(options.workers, 8, 'workers');
  const timeoutMs = toPositiveInteger(options.timeout, 120, 'timeout') * 1000;
  const evidence = evidencePath('queue', 'claims.record.json');
  assertFree(options, evidence);

  const api = new Api({ url: server });
  await waitForServer(api);
  const service = api.as(token);
  const account = await registerAccount(api, newLabel('queue'));
  const fileId = await uploadDataset(account.api, options.storageUrl);
  const queued = [];
  for (let index = 1; index <= experiments; index += 1) {
    const experimentId = await createConfiguredExperiment(account.api, {
      name: `Перевірка якості: черга ${index}`,
      fileId,
      graph: '32',
      queue: 'local',
    });
    for (const run of await startComputing(account.api, experimentId)) {
      if (run.status !== 'queued') throw new Error(`Завдання ${run._id} не потрапило в чергу`);
      queued.push({ runId: run._id, experimentId });
    }
  }
  const own = new Set(queued.map(({ runId }) => runId));
  log(`Додано завдань: ${queued.length}, виконавців: ${workers}`);

  // Every worker has its own host name, because one machine runs one local run at a time.
  const startedAt = new Date().toISOString();
  const origin = performance.now();
  const claims = [];
  const errors = [];
  const label = newLabel('worker');
  await Promise.all(
    Array.from({ length: workers }, async (_, index) => {
      const worker = index + 1;
      while (performance.now() - origin < timeoutMs) {
        const run = await claimLocalRun(service, `${label}-${worker}`, ({ _id }) => own.has(_id));
        if (!run) {
          // Nothing is queued: finish when every run was seen, otherwise wait for a missing one.
          if (new Set(claims.map(({ runId }) => runId)).size >= queued.length) return;
          await sleep(200);
          continue;
        }
        const { _id: runId, executionId } = run;
        const claimedAtMs = Math.round(performance.now() - origin);
        const { data, error } = await service.send('completePipeline', {
          input: {
            pipelineId: runId,
            executionId,
            payload: createResult(Number.parseInt(runId.slice(-8), 16)),
          },
        });
        claims.push({
          runId,
          worker,
          executionId,
          claimedAtMs,
          saved: data?.completePipeline === true,
        });
        if (error) errors.push(`${runId}: ${error.message}`);
      }
    })
  );

  const counts = countClaims(
    queued.map(({ runId }) => runId),
    claims
  );
  let completed = 0;
  for (const experimentId of new Set(queued.map((item) => item.experimentId))) {
    const pipelines = await account.api.must('pipelines', { experimentId });
    completed += pipelines.filter(
      ({ status, computingResult }) => status === 'completed' && computingResult
    ).length;
  }
  const passed =
    counts.claimedOnce === counts.added && counts.duplicated === 0 && counts.lost === 0;
  const base = { scenario: 'queue', operation: 'claim', run: 1, sample_count: counts.added };
  const count = (metric, value) => ({ ...base, metric, value, unit: 'count', status: 'measured' });
  saveRecord(options, evidence, {
    scenario: 'queue',
    startedAt,
    parameters: { tasks: counts.added, workers, queue: 'local' },
    counts: { ...counts, completedWithResult: completed },
    errors,
    claims,
    rows: [
      count('tasks_added', counts.added),
      count('tasks_claimed_once', counts.claimedOnce),
      count('tasks_duplicated', counts.duplicated),
      count('tasks_lost', counts.lost),
      count('workers', workers),
      checkRow({ ...base, notes: 'кожне завдання видано рівно один раз' }, passed),
      checkRow(
        {
          ...base,
          operation: 'save_result',
          notes: `завершених завдань зі збереженим результатом: ${completed}`,
        },
        completed === counts.added
      ),
    ],
  });
  log(
    `Видано один раз ${counts.claimedOnce}, дубльовано ${counts.duplicated}, втрачено ${counts.lost}, ` +
      `завершено з результатом ${completed}: ${passed && completed === counts.added ? 'pass' : 'fail'}`
  );
};
