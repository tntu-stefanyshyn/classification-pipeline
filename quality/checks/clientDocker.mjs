import path from 'node:path';

import { Api } from '../lib/api.mjs';
import { launchClient, openExperiment, packageApplication, signIn } from '../lib/clientApp.mjs';
import { describeDocker, describeImage } from '../lib/environment.mjs';
import {
  createConfiguredExperiment,
  newLabel,
  registerAccount,
  uploadDataset,
  waitForServer,
} from '../lib/experiments.mjs';
import {
  log,
  readOptions,
  requireServer,
  requireServiceToken,
  root,
  toPositiveInteger,
} from '../lib/options.mjs';
import { assertFree, checkRow, evidencePath, saveRecord, writeEvidence } from '../lib/records.mjs';
import { addSecret } from '../lib/redact.mjs';
import { round } from '../lib/stats.mjs';

const IMAGE = 'eeg-quality-aws-jobs';
const EXPERIMENT_NAME = 'Перевірка якості: локальне обчислення';

const evidence = evidencePath('client-docker', 'run.record.json');
const logEvidence = evidencePath('client-docker', 'client.log');

export const clientDocker = async (argv) => {
  const options = readOptions(argv, {
    image: { type: 'string', default: IMAGE },
    timeout: { type: 'string' },
  });
  const server = requireServer(options);
  const token = requireServiceToken(options);
  addSecret(token);
  const timeoutMs = toPositiveInteger(options.timeout, 1800, 'timeout') * 1000;
  assertFree(options, evidence);
  const docker = describeDocker();
  if (!docker) throw new Error('Docker недоступний.');

  const api = new Api({ url: server });
  await waitForServer(api);
  const account = await registerAccount(api, newLabel('client-docker'));
  const fileId = await uploadDataset(account.api, options.storageUrl);
  const experimentId = await createConfiguredExperiment(account.api, {
    name: EXPERIMENT_NAME,
    fileId,
    graph: '1',
    queue: 'local',
    folds: 2,
    searchMinutes: 1,
  });

  log('Збираю клієнт…');
  const { executable } = packageApplication(server);
  const startedAt = new Date().toISOString();
  const checks = {
    launch: false,
    sign_in: false,
    start: false,
    complete: false,
    show_result: false,
  };
  let failure = null;
  let seconds = null;
  let result = null;
  let pageText = '';
  let runtime = null;
  let output = '';
  let client;
  try {
    client = await launchClient(executable, {
      unpacked: true,
      env: {
        LOCAL_WORKER_ENABLED: 'true',
        BACKEND_SERVICE_TOKEN: token,
        // Where the client builds the image from when there is none.
        AWS_JOBS_DIR: path.join(root, 'aws-jobs'),
        LOCAL_WORKER_DOCKER_IMAGE: options.image,
        LOCAL_WORKER_REBUILD_IMAGE: 'false',
      },
    });
    runtime = client.versions;
    const { page } = client;
    checks.launch = true;
    await signIn(page, account);
    checks.sign_in = true;
    await openExperiment(page, experimentId);
    log('Запускаю обчислення кнопкою клієнта…');
    await page.click('button', 'Перейти до обчислень');
    const clickedAt = performance.now();
    checks.start = true;
    await page.waitFor(
      'завершення обчислення',
      () => Boolean(document.querySelector('.path-table .status-pill.status-completed')),
      [],
      timeoutMs
    );
    seconds = round((performance.now() - clickedAt) / 1000, 1);
    checks.complete = true;

    const pipelines = await account.api.must('pipelines', { experimentId });
    result = pipelines[0].computingResult;
    // The window of results prints the scores of every fold as they are stored.
    await page.click('.path-table button[title="Результати"]');
    const values = [...result.accuracyScores, ...result.f1Scores, ...result.rocAucScores].map(
      String
    );
    await page.waitFor(
      'значення метрик у вікні результатів',
      (expected) => {
        const cells = [...document.querySelectorAll('.modal .result-snippet')].map((cell) =>
          cell.textContent.trim()
        );
        return expected.length > 0 && expected.every((value) => cells.includes(value));
      },
      [values]
    );
    checks.show_result = pipelines.length === 1;
  } catch (error) {
    failure = error.message;
    output = error.output ?? '';
  } finally {
    if (client) {
      pageText = (await client.page.text().catch(() => '')).slice(0, 20_000);
      output = client.output();
      await client.close();
    }
  }

  const NOTES = {
    launch: 'клієнт запущено з теки збірки',
    sign_in: 'вхід на тестовий сервер',
    start: 'обчислення запущено кнопкою «Перейти до обчислень»',
    complete: 'клієнт показав стан «Завершено»',
    show_result: 'вікно результатів показує метрики, збережені на сервері',
  };
  const base = { scenario: 'client_docker', run: 1, sample_count: 1 };
  let blocked = false;
  const rows = Object.entries(checks).map(([operation, passed]) => {
    if (blocked) {
      const notes = 'попередній крок не пройдено';
      return {
        ...base,
        operation,
        sample_count: '',
        metric: 'criterion_met',
        unit: 'bool',
        status: 'not_run',
        notes,
      };
    }
    blocked = !passed;
    return checkRow({ ...base, operation, notes: passed ? NOTES[operation] : failure }, passed);
  });
  writeEvidence(options, logEvidence, output);
  saveRecord(options, evidence, {
    scenario: 'client_docker',
    startedAt,
    parameters: { configurations: 1, folds: 2, searchMinutes: 1, queue: 'local' },
    docker,
    image: describeImage(options.image),
    runtime,
    failure,
    result,
    pageText,
    log: logEvidence,
    rows: [
      ...rows,
      ...(seconds === null
        ? []
        : [
            {
              ...base,
              operation: 'complete',
              metric: 'time_to_completion',
              value: seconds,
              unit: 's',
              status: 'measured',
              notes: 'від натискання кнопки до стану «Завершено» у вікні клієнта',
            },
          ]),
    ],
  });
  for (const { operation, status, notes } of rows) log(`${operation}: ${status} (${notes})`);
  if (failure) process.exitCode = 1;
};
