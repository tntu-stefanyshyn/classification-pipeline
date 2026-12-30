import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { connectToClient } from './cdp.mjs';
import { tryRun } from './environment.mjs';
import { root, sleep } from './options.mjs';

const desktopDir = path.join(root, 'desktop');
const manifest = JSON.parse(readFileSync(path.join(desktopDir, 'package.json'), 'utf8'));
const { productName, version, name: packageName } = manifest;
const outDir = path.join(desktopDir, 'out');

/** Runs a command, returns its whole output and fails with the end of it. */
const run = (command, args, options = {}) => {
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  const output = `${stdout ?? ''}${stderr ?? ''}`;
  if (error || status !== 0) {
    // Tools print the cause in the middle of a long log.
    const cause = /^(?:Error|E): .+$/m.exec(output)?.[0];
    const reason = error?.message ?? cause ?? `код завершення ${status}`;
    throw Object.assign(new Error(`${path.basename(command)}: ${reason}`), { output });
  }
  return output;
};

const forge = (command, server, args = []) =>
  run('npm', ['run', command, '--workspace', 'desktop', ...(args.length ? ['--', ...args] : [])], {
    // The address of the server becomes a part of the package; it wins over desktop/.env.
    env: { ...process.env, VITE_GRAPHQL_ENDPOINT: server },
    shell: process.platform === 'win32',
  });

const findFile = (dir, test) =>
  (existsSync(dir) ? readdirSync(dir, { recursive: true }) : [])
    .map((name) => path.join(dir, String(name)))
    .filter((file) => test(path.basename(file)) && statSync(file).isFile())
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;

const isInstalled = (dir) => {
  if (existsSync(dir)) {
    throw new Error(`Клієнт уже встановлено (${dir}). Видаліть його або візьміть чисту машину.`);
  }
};

const asRoot = (command, args) =>
  process.getuid() === 0 ? [command, args] : ['sudo', [command, ...args]];

// Named after the product, or after the package when forge.config.ts sets `executableName`.
const findExecutable = (dir, extension = '') =>
  [productName, packageName]
    .map((name) => path.join(dir, `${name}${extension}`))
    .find((file) => existsSync(file)) ?? null;

const windowsDir = path.join(process.env.LOCALAPPDATA ?? '', packageName);
const macApp = path.join(os.homedir(), 'Applications', `${productName}.app`);

/** How one platform builds, installs, starts and removes its package. */
const PLATFORMS = {
  linux: {
    maker: '@electron-forge/maker-deb',
    isPackage: (name) => name.endsWith('.deb'),
    assertAbsent: () => {
      if (tryRun('dpkg-query', ['-W', '-f=${Status}', packageName])?.includes('installed')) {
        throw new Error(
          `Пакет ${packageName} уже встановлено. Видаліть його або візьміть чисту машину.`
        );
      }
    },
    install: (file) =>
      run(...asRoot('apt-get', ['install', '-y', file]), { stdio: ['inherit', 'pipe', 'pipe'] }),
    installedVersion: () => tryRun('dpkg-query', ['-W', '-f=${Version}', packageName]),
    executable: () => `/usr/bin/${packageName}`,
    uninstall: () =>
      run(...asRoot('apt-get', ['purge', '-y', packageName]), {
        stdio: ['inherit', 'pipe', 'pipe'],
      }),
    unpacked: (dir) => findExecutable(dir),
  },
  win32: {
    maker: '@electron-forge/maker-squirrel',
    isPackage: (name) => name.endsWith(' Setup.exe'),
    assertAbsent: () => isInstalled(windowsDir),
    install: (file) => run(file, ['--silent']),
    installedVersion: () =>
      /^app-(.+)$/.exec(readdirSync(windowsDir).find((name) => name.startsWith('app-')) ?? '')?.[1],
    executable: () => findExecutable(path.join(windowsDir, `app-${version}`), '.exe'),
    uninstall: () => run(path.join(windowsDir, 'Update.exe'), ['--uninstall', '-s']),
    unpacked: (dir) => findExecutable(dir, '.exe'),
  },
  darwin: {
    maker: '@electron-forge/maker-zip',
    isPackage: (name) => name.endsWith('.zip'),
    assertAbsent: () => isInstalled(macApp),
    install: (file) => run('ditto', ['-x', '-k', file, path.dirname(macApp)]),
    installedVersion: () =>
      tryRun('defaults', [
        'read',
        path.join(macApp, 'Contents/Info'),
        'CFBundleShortVersionString',
      ]),
    executable: () => findExecutable(path.join(macApp, 'Contents/MacOS')),
    uninstall: () => rmSync(macApp, { recursive: true }),
    unpacked: (dir) => findExecutable(path.join(dir, `${productName}.app`, 'Contents/MacOS')),
  },
};

const platform = PLATFORMS[process.platform];

const makeDir = path.join(outDir, 'make');

export const clientPackage = {
  version,
  build: (server) => {
    // Only a file made by this build may be installed.
    const old = findFile(makeDir, platform.isPackage);
    if (old) rmSync(old);
    const output = forge('make', server, ['--targets', platform.maker]);
    const file = findFile(makeDir, platform.isPackage);
    if (!file) throw Object.assign(new Error('Збирання не створило пакета'), { output });
    return { output, file };
  },
  describe: (file) => ({
    file: path.basename(file),
    sizeMb: Math.round((statSync(file).size / 1024 ** 2) * 10) / 10,
    sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
  }),
  assertAbsent: () => platform.assertAbsent(),
  install: (file) => platform.install(file),
  installedVersion: () => platform.installedVersion() ?? null,
  installedExecutable: () => platform.executable(),
  uninstall: () => platform.uninstall(),
};

/** The application folder that `electron-forge package` (also as a part of `make`) leaves. */
export const unpackedExecutable = () =>
  platform.unpacked(path.join(outDir, `${productName}-${process.platform}-${os.arch()}`));

export const packageApplication = (server) => {
  const output = forge('package', server);
  const executable = unpackedExecutable();
  if (!executable) throw Object.assign(new Error('Збирання не створило застосунку'), { output });
  return { output, executable };
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/**
 * Chromium's own sandbox needs what a container and an unpacked Linux folder do not have (a user
 * namespace or a setuid helper). The check turns it off only there and records it.
 */
const needsNoSandbox = (unpacked) =>
  process.platform === 'linux' && (process.getuid() === 0 || unpacked);

/** Starts the client with an empty temporary profile, so the profile of the user stays untouched. */
export const launchClient = async (executable, { unpacked = false, env = {} } = {}) => {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'quality-client-'));
  const port = await freePort();
  const noSandbox = needsNoSandbox(unpacked);
  const child = spawn(
    executable,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      ...(noSandbox ? ['--no-sandbox'] : []),
    ],
    {
      env: { ...process.env, LOCAL_WORKER_ENABLED: 'false', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  let running = true;
  const exited = new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', (error) => {
      output += error.message;
      resolve();
    });
  }).then(() => {
    running = false;
  });

  const client = {
    noSandbox,
    output: () => output,
    close: async () => {
      client.page?.close();
      child.kill();
      await Promise.race([exited, sleep(10_000)]);
      if (running) child.kill('SIGKILL');
      await Promise.race([exited, sleep(5_000)]);
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    },
  };
  try {
    client.page = await connectToClient(port, 60_000, () => running);
    // The session is stored in the profile; stop before signing in if another one is in use.
    if (
      !existsSync(path.join(profile, 'Local State')) &&
      !existsSync(path.join(profile, 'Local Storage'))
    ) {
      throw new Error('Клієнт не використав тимчасовий профіль');
    }
    const agent = await client.page.run(() => navigator.userAgent);
    client.versions = {
      electron: /Electron\/(\S+)/.exec(agent)?.[1] ?? null,
      chrome: /Chrome\/(\S+)/.exec(agent)?.[1] ?? null,
    };
  } catch (error) {
    await client.close();
    throw Object.assign(error, { output });
  }
  return client;
};

/** Signs in through the form; the private page opens only after the server has answered. */
export const signIn = async (page, { email, password }) => {
  await page.waitFor('сторінка входу', () => location.hash.startsWith('#/login'));
  await page.type('input[name=email]', email);
  await page.type('input[name=password]', password);
  await page.click('form button[type=submit]');
  await page.waitFor('вхід у систему', () => {
    // The form keeps an empty line for the message, so only a text counts.
    const error = document.querySelector('form .error, form .alert')?.textContent.trim();
    if (error) throw new Error(`Форма входу: ${error}`);
    return location.hash.startsWith('#/app');
  });
};

/** Opens the experiment from the list of experiments, as a user does. */
export const openExperiment = async (page, experimentId) => {
  await page.run(() => {
    location.hash = '#/app/experiments';
  });
  await page.click(`a.table-link[href$="/app/experiments/${experimentId}"]`);
  await page.waitFor('сторінка експерименту', (id) => location.hash === `#/app/experiments/${id}`, [
    experimentId,
  ]);
};
