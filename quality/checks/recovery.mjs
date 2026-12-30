import { Api } from '../lib/api.mjs';
import { tryRun } from '../lib/environment.mjs';
import {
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
  waitFor,
} from '../lib/options.mjs';
import { assertFree, checkRow, evidencePath, saveRecord } from '../lib/records.mjs';
import { addSecret } from '../lib/redact.mjs';
import { median, round } from '../lib/stats.mjs';
import { createResult } from '../lib/synthetic.mjs';

const START_TIMEOUT_MS = 5 * 60_000;
const STOP_TIMEOUT_MS = 60_000;
const STOP_MESSAGE = 'Зупинено користувачем';
const COMPLETE_MESSAGE = 'Завершено';

/** The compute container of a run: its environment names the pipeline. */
const findContainer = (pipelineId) => {
  const ids = (tryRun('docker', ['ps', '-q', '--no-trunc']) ?? '').split('\n').filter(Boolean);
  return ids.find((id) =>
    tryRun('docker', ['inspect', id, '--format', '{{json .Config.Env}}'])?.includes(pipelineId)
  );
};

const interrupt = {
  /** The user presses Stop. */
  stop: async ({ account, runId }) => {
    await account.api.must('stopExperimentRun', { input: { runId } });
  },
  /** The compute container dies; needs Docker of the test server on this machine. */
  kill: async ({ runId }) => {
    const id = await waitFor(() => findContainer(runId), { timeoutMs: 30_000 });
    if (!id)
      throw new Error('Контейнер обчислення не знайдено; режим kill потребує локального Docker.');
    if (tryRun('docker', ['kill', id]) === null) throw new Error('docker kill не спрацював');
  },
};

const attemptRecovery = async ({ account, service, fileId, method, attempt, settings }) => {
  const experimentId = await createConfiguredExperiment(account.api, {
    name: `Перевірка якості: повтор ${method} ${attempt}`,
    fileId,
    graph: '1',
    queue: 'cloud',
    folds: 2,
    searchMinutes: 1,
  });
  const read = () => account.api.must('pipelines', { experimentId });
  const readUntil = (test, timeoutMs) =>
    waitFor(async () => (await read()).find(test), { timeoutMs, intervalMs: 1_000 });

  const [{ _id: runId }] = await startComputing(account.api, experimentId);
  const first = await readUntil(({ status }) => status === 'running', START_TIMEOUT_MS);
  if (!first) throw new Error('Виконавець сервера не взяв завдання. Перевірте журнал backend.');
  // Interrupts real work, not the start of the container.
  await sleep(settings.interruptAfterSeconds * 1000);
  await interrupt[method]({ account, runId });

  const stopped = await readUntil(({ status }) => status === 'idle', STOP_TIMEOUT_MS);
  const stopMessage = stopped?.history.at(-1)?.message ?? '';
  const state = {
    status: stopped?.status ?? (await read())[0].status,
    message: stopMessage.slice(0, 500),
    hasResult: Boolean(stopped?.computingResult),
  };
  const interruptedState =
    state.status === 'idle' &&
    !state.hasResult &&
    (method === 'stop' ? stopMessage === STOP_MESSAGE : stopMessage !== '');

  const retriedAt = performance.now();
  const retry = await account.api.send('enqueueExperimentRuns', {
    input: { experimentId, pipelineId: runId, queue: 'cloud' },
  });
  const retryAllowed = !retry.error && retry.data.enqueueExperimentRuns === true;
  const finished = retryAllowed
    ? await readUntil(({ status }) => status === 'completed', settings.retryTimeoutMs)
    : null;
  const retrySeconds = finished ? round((performance.now() - retriedAt) / 1000, 1) : null;

  // A late report of the interrupted execution must not add or replace the result.
  let staleAccepted = null;
  let single = false;
  let completions = 0;
  let runs = 0;
  if (finished) {
    staleAccepted = await service.must('completePipeline', {
      input: { pipelineId: runId, executionId: first.executionId, payload: createResult(1) },
    });
    const after = await read();
    runs = after.length;
    completions = after[0].history.filter(({ message }) => message === COMPLETE_MESSAGE).length;
    single =
      runs === 1 &&
      completions === 1 &&
      staleAccepted === false &&
      Boolean(after[0].computingResult?.accuracyScores.length) &&
      JSON.stringify(after[0].computingResult) === JSON.stringify(finished.computingResult) &&
      after[0].executionId !== first.executionId;
  }
  return {
    method,
    attempt,
    pipelineId: runId,
    state,
    interruptedState,
    retryAllowed,
    completed: Boolean(finished),
    retrySeconds,
    single,
    details: {
      runs,
      completions,
      staleReportAccepted: staleAccepted,
      firstExecutionId: first.executionId,
      lastExecutionId: finished?.executionId ?? null,
      result: finished?.computingResult ?? null,
      history: finished?.history ?? null,
    },
  };
};

export const recovery = async (argv) => {
  const options = readOptions(argv, {
    attempts: { type: 'string' },
    interrupt: { type: 'string' },
    'interrupt-after': { type: 'string' },
    timeout: { type: 'string' },
  });
  const server = requireServer(options);
  const token = requireServiceToken(options);
  addSecret(token);
  const attempts = toPositiveInteger(options.attempts, options.trial ? 1 : 5, 'attempts');
  const methods = (options.interrupt ?? 'stop').split(',').map((name) => name.trim());
  if (methods.some((name) => !Object.hasOwn(interrupt, name))) {
    throw new Error('--interrupt: stop, kill або stop,kill');
  }
  const settings = {
    interruptAfterSeconds: toPositiveInteger(options['interrupt-after'], 10, 'interrupt-after'),
    retryTimeoutMs: toPositiveInteger(options.timeout, 900, 'timeout') * 1000,
  };
  methods.forEach((method) =>
    assertFree(options, evidencePath('recovery', `${method}.record.json`))
  );

  const api = new Api({ url: server });
  await waitForServer(api);
  const account = await registerAccount(api, newLabel('recovery'));
  const fileId = await uploadDataset(account.api, options.storageUrl);
  for (const method of methods) {
    const startedAt = new Date().toISOString();
    const results = [];
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      log(`Переривання ${method}, спроба ${attempt}/${attempts}`);
      const result = await attemptRecovery({
        account,
        service: api.as(token),
        fileId,
        method,
        attempt,
        settings,
      });
      results.push(result);
      log(
        `  стан ${result.state.status}, повтор дозволено: ${result.retryAllowed}, ` +
          `завершено: ${result.completed} (${result.retrySeconds ?? '—'} с), один результат: ${result.single}`
      );
    }
    const base = { scenario: 'recovery', sample_count: attempts };
    const check = (operation, name, notes) =>
      checkRow(
        { ...base, operation: `${method}_${operation}`, notes },
        results.every((result) => result[name])
      );
    const times = results.map(({ retrySeconds }) => retrySeconds).filter((value) => value !== null);
    const share = (times.length / attempts) * 100;
    saveRecord(options, evidencePath('recovery', `${method}.record.json`), {
      scenario: 'recovery',
      startedAt,
      parameters: { attempts, method, ...settings, folds: 2, searchMinutes: 1 },
      attempts: results,
      rows: [
        check(
          'interrupted_state',
          'interruptedState',
          'після переривання: idle, причина в історії, без результату'
        ),
        check('retry_allowed', 'retryAllowed', 'сервер прийняв повторний запуск'),
        check('retry_completed', 'completed', 'повторний запуск завершено'),
        check(
          'single_result',
          'single',
          'один результат; запізнілий звіт перерваного виконання відхилено'
        ),
        {
          ...base,
          operation: `${method}_retry`,
          metric: 'completed_share',
          value: round(share, 1),
          unit: '%',
          status: 'measured',
        },
        ...results
          .filter(({ retrySeconds }) => retrySeconds !== null)
          .map(({ attempt, retrySeconds }) => ({
            scenario: 'recovery',
            run: attempt,
            operation: `${method}_retry`,
            metric: 'time_to_completion',
            value: retrySeconds,
            unit: 's',
            sample_count: 1,
            status: 'measured',
            notes:
              'від повторного запуску до завершення; містить очікування черги й добір параметрів (1 хв)',
          })),
        ...(times.length
          ? [
              {
                ...base,
                operation: `${method}_retry`,
                metric: 'time_to_completion_median',
                value: round(median(times), 1),
                unit: 's',
                sample_count: times.length,
                status: 'measured',
              },
            ]
          : []),
      ],
    });
  }
};
