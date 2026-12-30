import { randomBytes } from 'node:crypto';

import { sleep } from './options.mjs';
import { addSecret } from './redact.mjs';
import { createDataset } from './synthetic.mjs';

const WEIGHTS = { accuracy: 0.31, f1: 0.31, rocAuc: 0.31, ntps: 0.07 };

/** Technologies per stage; the paths are all their combinations (`GraphManager`). */
export const GRAPHS = {
  // {CSP, ASR, ICA, PCA} on or off x {SVM, CNN}, as in scripts/run-cnn-32-experiment.mjs.
  32: [
    ['PREPROCESSING', ['CSP']],
    ['DATA_ENHANCEMENT', ['Приглушення короткочасних артефактів']],
    ['FEATURE_EXTRACTION', ['ICA']],
    ['DIMENSIONALITY_REDUCTION', ['PCA']],
    ['CLASSIFICATION', ['SVM', 'CNN']],
  ],
  1: [['CLASSIFICATION', ['SVM']]],
};

/** A new test account with a random password; its address belongs to a reserved domain. */
export const registerAccount = async (api, label) => {
  const email = `quality-${label}@example.test`;
  const password = randomBytes(18).toString('base64url');
  const { token } = await api.must('register', { email, password, name: `Quality ${label}` });
  addSecret(password, token);
  return { email, password, api: api.as(token) };
};

export const newLabel = (prefix) => `${prefix}-${randomBytes(4).toString('hex')}`;

/** Uploads the synthetic dataset the way the desktop does and returns the id of the file. */
export const uploadDataset = async (api, storageUrl) => {
  const body = createDataset();
  const filename = 'quality-dataset.csv';
  const { url, key } = await api.must('signedUploadUrl', {
    input: { filename, mimeType: 'text/csv' },
  });
  const target = new URL(url);
  if (storageUrl) {
    const { protocol, host } = new URL(storageUrl);
    Object.assign(target, { protocol, host });
  }
  const response = await fetch(target, {
    method: 'PUT',
    headers: { 'content-type': 'text/csv' },
    body,
  });
  if (!response.ok) throw new Error(`Сховище не прийняло файл: HTTP ${response.status}`);
  const file = await api.must('createUploadedFile', {
    input: { filename, storageKey: key, sizeMb: 1 },
  });
  return file._id;
};

export const createConfiguredExperiment = async (
  api,
  { name, fileId, graph, queue, folds = 5, searchMinutes = 30 }
) => {
  const technologies = await api.must('technologies');
  const stages = GRAPHS[graph].map(([stage, names]) => ({
    stage,
    technologyIds: names.map((technology) => {
      const found = technologies.find((item) => item.stage === stage && item.name === technology);
      if (!found) throw new Error(`На сервері немає технології ${stage}/${technology}`);
      return found._id;
    }),
  }));
  const { _id } = await api.must('createExperiment', {
    input: { name, description: 'Синтетичні дані для перевірки якості', fileId },
  });
  await api.must('generateExperimentGraph', { input: { _id, stages } });
  await api.must('updateExperiment', {
    input: {
      _id,
      graphSettings: {
        metrics: WEIGHTS,
        queues: [queue],
        folds,
        hyperOptimizationMinutesPerPipeline: searchMinutes,
        predictDataPercent: 20,
      },
      graphComputationMode: queue,
    },
  });
  return _id;
};

/** Generates the pipelines; with one queue selected the backend puts them into it at once. */
export const startComputing = async (api, experimentId) => {
  await api.must('changeExperimentStatus', { input: { experimentId, status: 'computing' } });
  return api.must('pipelines', { experimentId });
};

/**
 * Claims one run of the `local` queue as a worker. The queue belongs to the whole server, so a run
 * of anybody else goes back to `idle` and the check stops: it needs its own test instance.
 */
export const claimLocalRun = async (service, hostname, isOwn) => {
  const run = await service.must('claimExperimentRun', {
    queue: 'local',
    machineInfo: { hostname },
  });
  if (run && !isOwn(run)) {
    await service.must('failExperimentRun', {
      input: { runId: run._id, executionId: run.executionId, statusMessage: 'Повернуто тестом' },
    });
    throw new Error(
      `У черзі local є чуже завдання ${run._id}. Потрібен окремий тестовий сервер без інших користувачів.`
    );
  }
  return run;
};

/** Reads the technologies and the version to be sure that a GraphQL backend of the project answers. */
export const waitForServer = async (api, timeoutMs = 60_000) => {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const { data, error } = await api.send('serverInfo', {}, { timeoutMs: 5_000 });
    if (!error) return data.serverInfo;
    if (performance.now() > deadline)
      throw new Error(`Сервер ${api.url} недоступний: ${error.message}`);
    await sleep(1_000);
  }
};
