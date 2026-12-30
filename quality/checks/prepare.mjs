import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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
  accountsFile,
  forEachLimited,
  log,
  readOptions,
  requireServer,
  requireServiceToken,
  sleep,
  toPositiveInteger,
} from '../lib/options.mjs';
import { addSecret } from '../lib/redact.mjs';
import { createResult } from '../lib/synthetic.mjs';

export const EXPERIMENT_NAME = 'Перевірка якості: готовий рейтинг';

export const readAccounts = (server) => {
  if (!existsSync(accountsFile)) {
    throw new Error('Немає підготовлених даних. Спочатку виконайте: npm run quality -- prepare');
  }
  const prepared = JSON.parse(readFileSync(accountsFile, 'utf8'));
  if (prepared.server !== server) {
    throw new Error(`Дані підготовлено для ${prepared.server}, а вказано ${server}.`);
  }
  addSecret(...prepared.accounts.map(({ password }) => password));
  return prepared;
};

/**
 * One account with one completed experiment. The results are synthetic and sent through the worker
 * API; the ranking itself is calculated by the real optimization container.
 */
const prepareAccount = async ({ api, service, options, label, index, lane, own, graph }) => {
  const account = await registerAccount(api, `${label}-${String(index + 1).padStart(3, '0')}`);
  const fileId = await uploadDataset(account.api, options.storageUrl);
  const experimentId = await createConfiguredExperiment(account.api, {
    name: EXPERIMENT_NAME,
    fileId,
    graph,
    queue: 'local',
  });
  own.add(experimentId);
  const pipelines = await startComputing(account.api, experimentId);

  // Lanes share the queue, so a lane may complete a run of a neighbour; that is fine.
  for (;;) {
    const run = await claimLocalRun(service, `${label}-worker-${lane}`, ({ experimentId: id }) =>
      own.has(id)
    );
    if (run) {
      const seed = Number.parseInt(run._id.slice(-8), 16);
      const accepted = await service.must('completePipeline', {
        input: { pipelineId: run._id, executionId: run.executionId, payload: createResult(seed) },
      });
      if (!accepted) throw new Error(`Сервер не прийняв результат ${run._id}`);
      continue;
    }
    const current = await account.api.must('pipelines', { experimentId });
    if (current.every(({ status }) => status === 'completed')) break;
    await sleep(200);
  }

  const best = await account.api.must(
    'optimizeExperimentRuns',
    { experimentId },
    { timeoutMs: 10 * 60_000 }
  );
  return {
    email: account.email,
    password: account.password,
    experimentId,
    pipelineCount: pipelines.length,
    bestPipelineId: best.runId,
    bestScore: best.score,
  };
};

export const prepare = async (argv) => {
  const options = readOptions(argv, {
    sessions: { type: 'string' },
    configurations: { type: 'string' },
  });
  const server = requireServer(options);
  const sessions = toPositiveInteger(options.sessions, options.trial ? 5 : 100, 'sessions');
  const graph = options.configurations ?? '32';
  if (!['1', '32'].includes(graph)) throw new Error('--configurations: 1 або 32.');
  const token = requireServiceToken(options);
  addSecret(token);

  const api = new Api({ url: server });
  await waitForServer(api);
  const service = api.as(token);
  const existing = existsSync(accountsFile) ? JSON.parse(readFileSync(accountsFile, 'utf8')) : null;
  const reusable = existing?.server === server && existing.configurations === Number(graph);
  const prepared = reusable
    ? existing
    : { server, configurations: Number(graph), createdAt: new Date().toISOString(), accounts: [] };
  const missing = sessions - prepared.accounts.length;
  if (missing <= 0) {
    log(`Уже підготовлено акаунтів: ${prepared.accounts.length}`);
    return;
  }

  const label = newLabel('user');
  const own = new Set();
  mkdirSync(path.dirname(accountsFile), { recursive: true });
  await forEachLimited(Array.from({ length: missing }), 4, async (_, index, lane) => {
    const account = await prepareAccount({ api, service, options, label, index, lane, own, graph });
    prepared.accounts.push(account);
    // Saved after every account, so an interrupted preparation continues where it stopped.
    writeFileSync(accountsFile, `${JSON.stringify(prepared, null, 2)}\n`, { mode: 0o600 });
    log(`Підготовлено ${prepared.accounts.length}/${sessions}: конвеєрів ${account.pipelineCount}`);
  });
};
