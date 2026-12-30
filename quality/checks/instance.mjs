import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  accountsFile,
  instanceEnvFile,
  log,
  readInstanceEnv,
  readOptions,
  root,
  stateDir,
  toPositiveInteger,
} from '../lib/options.mjs';

const composeFile = path.join(root, 'quality/instance/docker-compose.yml');

const compose = (...args) => {
  const { status, error } = spawnSync(
    'docker',
    ['compose', '--env-file', instanceEnvFile, '-f', composeFile, ...args],
    { stdio: 'inherit', cwd: root }
  );
  if (error) throw error;
  if (status !== 0) throw new Error(`docker compose ${args[0]}: код завершення ${status}`);
};

/** Creates the secrets once; a port given later replaces the stored one. */
const writeInstanceEnv = ({ port, storagePort }) => {
  const old = readInstanceEnv();
  const backendPort = port ?? old.QUALITY_BACKEND_PORT ?? 4400;
  const values = {
    QUALITY_BACKEND_PORT: backendPort,
    QUALITY_STORAGE_PORT: storagePort ?? old.QUALITY_STORAGE_PORT ?? 4490,
    QUALITY_JWT_SECRET: old.QUALITY_JWT_SECRET ?? randomBytes(48).toString('base64url'),
    QUALITY_SERVICE_TOKEN: old.QUALITY_SERVICE_TOKEN ?? randomBytes(48).toString('base64url'),
    QUALITY_ACCESS_TOKEN_TTL: old.QUALITY_ACCESS_TOKEN_TTL ?? '2h',
  };
  // The signed URLs name host.docker.internal; this machine reaches the storage directly.
  values.QUALITY_STORAGE_URL = `http://127.0.0.1:${values.QUALITY_STORAGE_PORT}`;
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    instanceEnvFile,
    Object.entries(values)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(''),
    { mode: 0o600 }
  );
  return values;
};

export const instance = (argv) => {
  const options = readOptions(argv, {
    port: { type: 'string' },
    'storage-port': { type: 'string' },
  });
  const [action] = options.positionals;
  if (action === 'up') {
    const values = writeInstanceEnv({
      port: toPositiveInteger(options.port, undefined, 'port'),
      storagePort: toPositiveInteger(options['storage-port'], undefined, 'storage-port'),
    });
    compose('up', '-d', '--build', '--wait', 'mongo', 'storage', 'aws-jobs', 'backend');
    log(`Тестовий сервер: http://localhost:${values.QUALITY_BACKEND_PORT}/graphql`);
    log(
      `Сервісний токен зберігається в ${path.relative(root, instanceEnvFile)} (поза результатами).`
    );
  } else if (action === 'down') {
    // Also removes the database volume, so the prepared accounts stop existing.
    compose('down', '--volumes');
    rmSync(accountsFile, { force: true });
  } else if (action === 'status') compose('ps');
  else if (action === 'logs') compose('logs', '--tail', '200', 'backend');
  else throw new Error('Дія: instance up | down | status | logs');
};
