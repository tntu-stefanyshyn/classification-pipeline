import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';

export const root = fileURLToPath(new URL('../..', import.meta.url));

/** Private files of the test instance (secrets, test passwords); never part of the results. */
export const stateDir = path.resolve(
  process.env.QUALITY_STATE_DIR || path.join(root, 'quality/.state')
);
export const instanceEnvFile = path.join(stateDir, 'instance.env');
export const accountsFile = path.resolve(
  process.env.QUALITY_ACCOUNTS_FILE || path.join(stateDir, 'accounts.json')
);

export const FULL_RESULTS_DIR = 'quality-results';
export const TRIAL_RESULTS_DIR = 'quality-results-trial';

const COMMON = {
  server: { type: 'string' },
  'storage-url': { type: 'string' },
  results: { type: 'string' },
  trial: { type: 'boolean' },
  replace: { type: 'boolean' },
  cpus: { type: 'string' },
  memory: { type: 'string' },
};

export const readInstanceEnv = () =>
  existsSync(instanceEnvFile) ? parseEnv(readFileSync(instanceEnvFile, 'utf8')) : {};

/** Arguments win over environment variables, those over the file of the local test instance. */
export const readOptions = (argv, extra = {}) => {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { ...COMMON, ...extra },
    allowPositionals: true,
  });
  const env = { ...readInstanceEnv(), ...process.env };
  const trial = values.trial ?? env.QUALITY_TRIAL === 'true';
  const resultsDir = path.resolve(
    root,
    values.results || env.QUALITY_RESULTS_DIR || (trial ? TRIAL_RESULTS_DIR : FULL_RESULTS_DIR)
  );
  if (trial && path.basename(resultsDir) === FULL_RESULTS_DIR) {
    throw new Error(`Пробний запуск не можна зберігати в ${FULL_RESULTS_DIR}/.`);
  }
  return {
    ...values,
    positionals,
    trial,
    resultsDir,
    replace: values.replace ?? false,
    server: values.server || env.QUALITY_SERVER_URL || '',
    storageUrl: values['storage-url'] || env.QUALITY_STORAGE_URL || '',
    serviceToken: env.QUALITY_SERVICE_TOKEN || '',
  };
};

/** Optional limits for the containers that the checks start themselves. */
export const dockerLimits = ({ cpus, memory }) => [
  ...(cpus ? ['--cpus', cpus] : []),
  ...(memory ? ['--memory', memory] : []),
];

export const requireServer = ({ server }) => {
  if (!server) {
    throw new Error(
      'Вкажіть тестовий сервер: --server http://<адреса>:<порт>/graphql або QUALITY_SERVER_URL.'
    );
  }
  const url = new URL(server);
  if (!url.pathname.endsWith('/graphql'))
    throw new Error('Адреса сервера має закінчуватися на /graphql.');
  return url.toString();
};

export const requireServiceToken = ({ serviceToken }) => {
  if (!serviceToken) {
    throw new Error(
      'Потрібна змінна QUALITY_SERVICE_TOKEN (BACKEND_SERVICE_TOKEN тестового сервера).'
    );
  }
  return serviceToken;
};

export const toPositiveNumber = (value, fallback, name) => {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0)
    throw new Error(`--${name} має бути додатним числом.`);
  return number;
};

export const toPositiveInteger = (value, fallback, name) => {
  if (value === undefined) return fallback;
  const number = toPositiveNumber(value, fallback, name);
  if (!Number.isInteger(number)) throw new Error(`--${name} має бути цілим числом.`);
  return number;
};

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Polls `probe` until it returns something truthy; returns it, or null after `timeoutMs`. */
export const waitFor = async (probe, { timeoutMs, intervalMs = 500 }) => {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (performance.now() >= deadline) return null;
    await sleep(intervalMs);
  }
};

/** Runs `task` for every item, at most `limit` at a time. */
export const forEachLimited = async (items, limit, task) => {
  const queue = items.map((item, index) => ({ item, index }));
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async (_, lane) => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await task(next.item, next.index, lane);
      }
    })
  );
};

export const log = (message) => console.log(`[${new Date().toISOString()}] ${message}`);
