import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { root } from './options.mjs';
import { round } from './stats.mjs';

/** Output of a command, or null when it is missing or fails. */
export const tryRun = (command, args, options = {}) => {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 60_000,
      ...options,
    }).trim();
  } catch {
    return null;
  }
};

const PLATFORM_NAMES = { win32: 'windows', darwin: 'macos', linux: 'linux' };
export const platformName = PLATFORM_NAMES[process.platform] ?? process.platform;
export const platformId = `${platformName}-${os.arch()}`;

const osName = () => {
  if (process.platform === 'linux') {
    const release = existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : '';
    return /^PRETTY_NAME="?(.+?)"?$/m.exec(release)?.[1] ?? 'Linux';
  }
  if (process.platform === 'darwin') {
    return `macOS ${tryRun('sw_vers', ['-productVersion']) ?? os.release()}`;
  }
  return os.version();
};

/** The machine this process runs on; the host name is left out on purpose. */
export const describeMachine = () => ({
  platform: platformId,
  os: osName(),
  kernel: os.release(),
  arch: os.arch(),
  wsl: /microsoft/i.test(os.release()),
  container: existsSync('/.dockerenv'),
  cpuModel: os.cpus()[0]?.model.trim() ?? null,
  logicalCpus: os.cpus().length,
  memoryGb: round(os.totalmem() / 1024 ** 3, 1),
  node: process.version,
});

export const describeCommit = () => {
  const commit = process.env.QUALITY_COMMIT || tryRun('git', ['rev-parse', 'HEAD'], { cwd: root });
  const status = tryRun('git', ['status', '--porcelain'], { cwd: root });
  return {
    commit: commit || null,
    // Unknown (null) inside a container, which has no .git.
    uncommittedChanges:
      process.env.QUALITY_UNCOMMITTED !== undefined
        ? process.env.QUALITY_UNCOMMITTED === 'true'
        : status === null
          ? null
          : status !== '',
  };
};

const readJson = (file) =>
  existsSync(path.join(root, file))
    ? JSON.parse(readFileSync(path.join(root, file), 'utf8'))
    : null;

const lockedVersion = (name) =>
  ['', 'backend/', 'desktop/']
    .map((dir) => readJson('package-lock.json')?.packages?.[`${dir}node_modules/${name}`]?.version)
    .find(Boolean) ?? null;

/** Versions recorded in the repository; what a machine really runs is in its own record. */
export const describeComponents = () => ({
  desktop: readJson('desktop/package.json')?.version ?? null,
  backend: readJson('backend/package.json')?.version ?? null,
  'aws-jobs':
    /^version = "(.+)"$/m.exec(
      readFileSync(path.join(root, 'aws-jobs/pyproject.toml'), 'utf8')
    )?.[1] ?? null,
  electron: lockedVersion('electron'),
  'apollo-server-express': lockedVersion('apollo-server-express'),
  graphql: lockedVersion('graphql'),
  mongoose: lockedVersion('mongoose'),
  mongoImage: /image: (mongo:\S+)/.exec(
    readFileSync(path.join(root, 'quality/instance/docker-compose.yml'), 'utf8')
  )?.[1],
});

export const describeDocker = () => {
  const version = tryRun('docker', ['version', '--format', '{{json .}}']);
  if (!version) return null;
  const { Client, Server } = JSON.parse(version);
  return Server ? { client: Client?.Version ?? null, server: Server.Version } : null;
};

export const describeImage = (name) => {
  const text = tryRun('docker', ['image', 'inspect', name, '--format', '{{.Id}}|{{.Created}}']);
  if (!text) return null;
  const [id, created] = text.split('|');
  return { name, id, created };
};
