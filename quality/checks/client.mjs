import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  clientPackage,
  launchClient,
  openExperiment,
  signIn,
  unpackedExecutable,
} from '../lib/clientApp.mjs';
import { describeCommit, platformName } from '../lib/environment.mjs';
import { dockerLimits, log, readOptions, requireServer, root } from '../lib/options.mjs';
import { assertFree, checkRow, evidencePath, saveRecord, writeEvidence } from '../lib/records.mjs';
import { round } from '../lib/stats.mjs';
import { EXPERIMENT_NAME, readAccounts } from './prepare.mjs';

export const CLIENT_STEPS = {
  package_build: 'пакет зібрано',
  install: 'пакет встановлено',
  launch: 'вікно клієнта відкрилося',
  connect_server: 'вхід на тестовий сервер через форму',
  open_experiment: 'тестовий експеримент і його рейтинг показано',
};

const evidence = evidencePath('client', `${platformName}.record.json`);
const logEvidence = evidencePath('client', `${platformName}.log`);

/** The experiment page must show the name and, first in the ranking, the best score. */
const checkExperimentPage = async (page, { experimentId, bestScore }) => {
  await openExperiment(page, experimentId);
  await page.waitFor(
    'назва експерименту й найкраща оцінка першою в рейтингу',
    (name, score) => {
      const first = document.querySelector(
        '.optimization-leaderboard-table tbody td.optimization-integral-column'
      );
      return document.body.innerText.includes(name) && first?.textContent.trim() === score;
    },
    [EXPERIMENT_NAME, bestScore.toFixed(6)]
  );
};

const runSteps = async (options, server) => {
  const [account] = readAccounts(server).accounts;
  const steps = [];
  const output = [];
  let failed = null;
  let client = null;
  let installed = false;
  const notes = {};
  const details = { packageVersion: clientPackage.version };

  const step = async (name, action) => {
    if (failed) {
      steps.push({ name, status: 'not_run', reason: `не пройдено крок ${failed}` });
      return;
    }
    log(`${name}…`);
    const startedAt = performance.now();
    try {
      await action();
      steps.push({
        name,
        status: 'pass',
        seconds: round((performance.now() - startedAt) / 1000, 1),
      });
    } catch (error) {
      failed = name;
      if (error.output) output.push(`== ${name}\n${error.output}`);
      steps.push({ name, status: 'fail', reason: error.message });
    }
    log(`  ${steps.at(-1).status} ${steps.at(-1).reason ?? ''}`);
  };

  try {
    let file;
    await step('package_build', () => {
      const built = clientPackage.build(server);
      ({ file } = built);
      output.push(`== package_build\n${built.output}`);
      details.package = clientPackage.describe(file);
    });
    if (options.unpacked) {
      // The folder is ready even when only the installer could not be made.
      failed = null;
      steps.push({
        name: 'install',
        status: 'not_run',
        reason:
          options.note ??
          (file ? 'режим --unpacked' : 'пакет не зібрано, клієнт запущено з теки збірки'),
      });
    } else {
      await step('install', () => {
        clientPackage.assertAbsent();
        installed = true;
        output.push(`== install\n${clientPackage.install(file)}`);
        details.installedVersion = clientPackage.installedVersion();
        if (details.installedVersion !== clientPackage.version) {
          throw new Error(`Встановлено версію ${details.installedVersion}`);
        }
      });
    }
    await step('launch', async () => {
      const executable = options.unpacked
        ? unpackedExecutable()
        : clientPackage.installedExecutable();
      if (!executable) throw new Error('Немає теки зібраного застосунку');
      client = await launchClient(executable, { unpacked: options.unpacked });
      details.runtime = client.versions;
      details.chromiumSandbox = !client.noSandbox;
      if (options.unpacked) notes.launch = 'запущено з теки збірки, без встановлення';
      if (client.noSandbox) notes.launch = `${notes.launch ? `${notes.launch}; ` : ''}--no-sandbox`;
    });
    await step('connect_server', () => signIn(client.page, account));
    await step('open_experiment', () => checkExperimentPage(client.page, account));
    if (client) {
      output.push(`== Вивід клієнта\n${client.output()}`);
      details.pageText = (await client.page.text().catch(() => '')).slice(0, 20_000);
    }
  } finally {
    await client?.close();
    if (installed && !options.keep) {
      try {
        clientPackage.uninstall();
      } catch (error) {
        log(`Не вдалося видалити встановлений клієнт: ${error.message}`);
      }
    }
  }

  writeEvidence(options, logEvidence, `${output.join('\n\n')}\n`);
  saveRecord(options, evidence, {
    scenario: 'client',
    parameters: { server, unpacked: options.unpacked },
    ...details,
    log: logEvidence,
    steps,
    rows: steps.flatMap(({ name, status, seconds, reason }) => {
      const base = { scenario: 'client', operation: name, run: 1 };
      const text = [reason ?? CLIENT_STEPS[name], notes[name]].filter(Boolean).join('; ');
      if (status === 'not_run') {
        return [{ ...base, metric: 'criterion_met', unit: 'bool', status, notes: text }];
      }
      const check = checkRow({ ...base, sample_count: 1, notes: text }, status === 'pass');
      return seconds === undefined
        ? [check]
        : [
            check,
            {
              ...base,
              metric: 'duration',
              value: seconds,
              unit: 's',
              sample_count: 1,
              status: 'measured',
            },
          ];
    }),
  });
  if (steps.some(({ status }) => status === 'fail')) process.exitCode = 1;
};

const IMAGE = 'eeg-quality-client';

/** Localhost of the container is the container itself. */
const toContainerUrl = (server) => {
  const url = new URL(server);
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    url.hostname = 'host.docker.internal';
  return url.toString();
};

/** Runs the same steps in a clean Debian container with a virtual display. */
const runInContainer = (options, server) => {
  const docker = (args, settings = {}) => {
    const { status, error } = spawnSync('docker', args, {
      cwd: root,
      stdio: 'inherit',
      ...settings,
    });
    if (error) throw error;
    return status;
  };
  if (!options['skip-build']) {
    for (const [file, tag] of [
      ['Dockerfile.ci', 'eeg-quality-ci'],
      ['quality/client/Dockerfile', IMAGE],
    ]) {
      if (docker(['build', '--file', file, '--tag', tag, '.']) !== 0)
        throw new Error(`${tag} не зібрано`);
    }
  }
  const containerServer = toContainerUrl(server);
  const { commit, uncommittedChanges } = describeCommit();
  const { accounts } = readAccounts(server);
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'quality-client-'));
  const container = `${IMAGE}-${process.pid}`;
  try {
    // Only one test account goes into the container.
    const accountsFile = path.join(temporary, 'accounts.json');
    writeFileSync(
      accountsFile,
      JSON.stringify({ server: containerServer, accounts: accounts.slice(0, 1) })
    );
    const created = docker([
      // Xvfb does not report to a parent with pid 1, so xvfb-run needs an init process above it.
      ...['create', '--init', '--name', container, '--shm-size', '1g'],
      ...dockerLimits(options),
      ...['--add-host', 'host.docker.internal:host-gateway'],
      ...['--env', `QUALITY_COMMIT=${commit ?? ''}`],
      ...(uncommittedChanges === null
        ? []
        : ['--env', `QUALITY_UNCOMMITTED=${uncommittedChanges}`]),
      ...['--env', 'QUALITY_ACCOUNTS_FILE=/tmp/accounts.json'],
      IMAGE,
      ...['client', '--server', containerServer, '--results', '/tmp/results'],
      ...(options.trial ? ['--trial'] : []),
      ...(options.unpacked ? ['--unpacked'] : []),
    ]);
    if (created !== 0) throw new Error('Контейнер не створено');
    docker(['cp', accountsFile, `${container}:/tmp/accounts.json`]);
    process.exitCode = docker(['start', '--attach', container]);
    if (docker(['cp', `${container}:/tmp/results/.`, options.resultsDir]) !== 0) {
      throw new Error('Контейнер не залишив результатів');
    }
  } finally {
    docker(['rm', '--force', container], { stdio: 'ignore' });
    rmSync(temporary, { recursive: true, force: true });
  }
};

export const client = async (argv) => {
  const options = readOptions(argv, {
    container: { type: 'boolean' },
    unpacked: { type: 'boolean', default: false },
    // Why the package is not installed, for the report.
    note: { type: 'string' },
    keep: { type: 'boolean' },
    'skip-build': { type: 'boolean' },
  });
  const server = requireServer(options);
  if (options.container) {
    assertFree(options, evidencePath('client', 'linux.record.json'));
    runInContainer(options, server);
    return;
  }
  assertFree(options, evidence);
  await runSteps(options, server);
};
