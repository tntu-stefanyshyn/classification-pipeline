import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  describeCommit,
  describeComponents,
  describeMachine,
  tryRun,
} from '../lib/environment.mjs';
import { accountsFile, log, readInstanceEnv, readOptions, root } from '../lib/options.mjs';
import { COLUMNS, readRecords, toCsv, toRow } from '../lib/records.mjs';
import { addSecret, redact } from '../lib/redact.mjs';
import { CLIENT_STEPS } from './client.mjs';
import { FULL_PROFILE } from './load.mjs';
import { parseUnittest } from './regression.mjs';

const run = (command) => `npm run quality -- ${command}`;

const LEVELS = FULL_PROFILE.levels.split(',').map(Number);
const REPEATS = Array.from({ length: FULL_PROFILE.runs }, (_, index) => index + 1);

/** The complete plan; a part without a row in the records is added as `not_run`. */
const PLAN = [
  ...LEVELS.flatMap((level) =>
    REPEATS.map((repeat) => ({
      row: { scenario: 'api_load', concurrent_sessions: level, run: repeat },
      command: run('load --server <адреса>'),
    }))
  ),
  { row: { scenario: 'queue' }, command: run('queue') },
  { row: { scenario: 'recovery' }, command: run('recovery') },
  ...['desktop', 'backend', 'compute', 'optimization'].map((suite) => ({
    row: { scenario: 'regression', operation: `${suite}_tests` },
    command: run('regression'),
  })),
  { row: { scenario: 'test_groups' }, command: run('regression') },
  { row: { scenario: 'optimization_enumeration' }, command: run('regression') },
  ...['windows', 'linux', 'macos'].flatMap((platform) =>
    Object.keys(CLIENT_STEPS).map((operation) => ({
      row: { scenario: 'client', platform, operation },
      command: `${run('client --server <адреса>')} на ${platform}`,
    }))
  ),
  {
    row: { scenario: 'client_docker' },
    command: run('client-docker'),
  },
  {
    row: { scenario: 'usability' },
    command: `${run('usability init')}, заповнити форму, ${run('usability summary')}`,
  },
];

const covers = (row, planned) =>
  Object.entries(planned).every(([name, value]) =>
    // The plan names a platform without the architecture.
    name === 'platform' ? row.platform.startsWith(value) : String(row[name]) === String(value)
  );

/** A step that was skipped in one record may have been done in another one. */
export const dropCovered = (rows) =>
  rows.filter(
    (row) =>
      row.status !== 'not_run' ||
      !rows.some(
        (other) =>
          other.status !== 'not_run' &&
          ['scenario', 'operation', 'metric', 'concurrent_sessions'].every(
            (name) => other[name] === row[name]
          ) &&
          other.platform.split('-')[0] === row.platform.split('-')[0]
      )
  );

export const addMissing = (rows) => [
  ...rows,
  ...PLAN.filter(({ row }) => !rows.some((done) => covers(done, row))).map(({ row, command }) =>
    toRow({
      operation: 'all',
      metric: 'all',
      ...row,
      status: 'not_run',
      notes: `ще не виконано; команда: ${command}`,
    })
  ),
];

const cell = (value) =>
  String(value)
    .replaceAll('|', '\\|')
    .replace(/\s*\n\s*/g, ' ');
const table = (header, rows) =>
  [header, header.map(() => '---'), ...rows]
    .map((row) => `| ${row.map(cell).join(' | ')} |`)
    .join('\n');

const loadTable = (rows) => {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.concurrent_sessions}|${row.operation}`;
    const metrics = groups.get(key) ?? {};
    (metrics[row.metric] ??= []).push(row.value === '' ? '—' : row.value);
    groups.set(key, metrics);
  }
  const names = [
    'requests',
    'response_time_p50',
    'response_time_p95',
    'error_rate',
    'request_rate',
  ];
  return table(
    ['Сеансів', 'Операція', 'Запитів', 'p50, мс', 'p95, мс', 'Помилок, %', 'Запитів/с'],
    [...groups].map(([key, metrics]) => [
      ...key.split('|'),
      ...names.map((name) => (metrics[name] ?? ['—']).join(' / ')),
    ])
  );
};

const METRICS = {
  tests_total: 'тестів',
  tests_passed: 'пройдено',
  tests_failed: 'не пройдено',
  tests_skipped: 'пропущено',
  line_coverage: 'покриття рядків',
  line_coverage_loaded_files: 'покриття завантажених файлів',
  problems_checked: 'задач',
  problems_matched: 'збігів',
  tasks_added: 'додано',
  tasks_claimed_once: 'видано один раз',
  tasks_duplicated: 'дубльовано',
  tasks_lost: 'втрачено',
  workers: 'виконавців',
  completed_share: 'завершено повторів',
  time_to_completion: 'час до завершення',
  time_to_completion_median: 'медіана часу',
  duration: 'тривалість',
  independent_share: 'самостійно',
};
const UNITS = { count: '', bool: '', s: ' с', '%': ' %' };

/** One line per operation: its verdict and all its numbers. */
const otherTable = (rows) => {
  const groups = Map.groupBy(rows, (row) => [row.scenario, row.platform, row.operation].join('|'));
  return table(
    ['Перевірка', 'Платформа', 'Операція', 'Результат', 'Статус'],
    [...groups.values()].map((group) => {
      const [{ scenario, platform, operation }] = group;
      const verdict = group.find(({ metric }) => metric === 'criterion_met');
      const numbers = [...Map.groupBy(group, ({ metric }) => metric)]
        .filter(([metric]) => metric !== 'criterion_met')
        .map(
          ([metric, own]) =>
            `${METRICS[metric] ?? metric} ${own.map(({ value }) => value).join(' / ')}${UNITS[own[0].unit] ?? ` ${own[0].unit}`}`
        );
      return [
        scenario,
        platform,
        operation,
        [
          ...numbers,
          ...(!numbers.length || verdict?.status === 'fail' ? [verdict.notes] : []),
        ].join(', '),
        verdict?.status ?? 'measured',
      ];
    })
  );
};

/** Rows with the same reason need the same action, so they make one item. */
const todoList = (rows) =>
  [
    ...Map.groupBy(rows, ({ scenario, platform, notes }) =>
      [scenario, platform, notes].join('|')
    ).values(),
  ]
    .map((group) => {
      const [{ scenario, platform, notes }] = group;
      const parts = group.map(({ concurrent_sessions: sessions, run: repeat, operation }) =>
        sessions ? `${sessions} сеансів, повтор ${repeat}` : operation
      );
      const what = [...new Set(parts)].filter((name) => name !== 'all').join('; ');
      return `- [ ] **${[scenario, platform].filter(Boolean).join(', ')}**${what ? ` (${what})` : ''}: ${cell(notes)}`;
    })
    .join('\n');

export const renderSummary = ({ rows, trial, warnings, authorReport }) => {
  const done = rows.filter(({ status }) => status !== 'not_run');
  const load = done.filter(({ scenario }) => scenario === 'api_load');
  const other = done.filter(({ scenario }) => scenario !== 'api_load');
  const todo = rows.filter(({ status }) => status === 'not_run');
  const count = (status) => rows.filter((row) => row.status === status).length;
  const parts = [
    trial ? '# Пробний запуск тестів якості' : '# Результати тестів якості',
    ...(trial
      ? [
          '**Пробні дані.** Вони підтверджують лише роботу команд. Не переносьте їх до таблиці повних вимірювань.',
        ]
      : []),
    `Рядків у results.csv: pass ${count('pass')}, fail ${count('fail')}, measured ${count('measured')}, not_run ${count('not_run')}.`,
    ...(warnings.length ? ['## Застереження', warnings.map((text) => `- ${text}`).join('\n')] : []),
    '## Час відповіді API',
    ...(load.length
      ? [
          'Значення повторів розділено скіскою. Перцентилі пораховано лише за успішними відповідями стабільної фази. Порогів не задано, тому висновку pass/fail немає.',
          loadTable(load),
        ]
      : ['Ще не виміряно.']),
    '## Інші перевірки',
    other.length ? otherTable(other) : 'Ще не виконано.',
    ...(authorReport
      ? [
          '## Зручність: спостереження автора',
          `Джерело: ${authorReport.source}. Частку самостійного виконання й час не вимірювали цими перевірками, тому чисел тут немає.`,
          authorReport.usability.map((text) => `- ${text}`).join('\n'),
        ]
      : []),
    '## Ще потрібно провести',
    todo.length ? todoList(todo) : 'Усі перевірки виконано.',
  ];
  return `${parts.join('\n\n')}\n`;
};

/** Load records that a shorter profile produced must not pass for the complete measurement. */
const isShorter = ({ scenario, parameters }) =>
  scenario === 'api_load' &&
  ['warmup', 'duration', 'pause'].some((name) => parameters[name] !== FULL_PROFILE[name]);

/** The names of all existing tests with their results, for the single-file report. */
const renderTests = (records, resultsDir) =>
  records
    .filter(({ record }) => record.scenario === 'regression' && record.suite)
    .map(({ record }) => {
      const { suite, tests, rows } = record;
      const value = (metric) => rows.find((row) => row.metric === metric)?.value ?? 0;
      const total = value('tests_total');
      const allPassed = total > 0 && value('tests_passed') === total;
      const log = readFileSync(path.join(resultsDir, record.rows[0].evidence_file), 'utf8');
      // unittest does not keep a result next to a name, so a name is marked only when all passed.
      const list = tests?.length
        ? tests.map(({ name, result }) => `${result}: ${name}`)
        : (parseUnittest(log)?.names ?? []).map((name) => (allPassed ? `passed: ${name}` : name));
      const lines = list.map(
        (name, index) => `${index + 1}. ${name.replace(/([*_<>`|])/g, '\\$1')}`
      );
      return `### ${suite}: пройдено ${value('tests_passed')} з ${total}\n\n${lines.join('\n')}`;
    })
    .join('\n\n');

/** Files of other tools and machines may contain what this machine would have hidden. */
const redactRaw = (resultsDir) => {
  const rawDir = path.join(resultsDir, 'raw');
  if (!existsSync(rawDir)) return [];
  return readdirSync(rawDir, { recursive: true })
    .map(String)
    .filter((name) => statSync(path.join(rawDir, name)).isFile())
    .filter((name) => {
      const file = path.join(rawDir, name);
      const text = readFileSync(file, 'utf8');
      const clean = redact(text);
      if (clean !== text) writeFileSync(file, clean);
      return clean !== text;
    });
};

const describeEnvironment = (records, options) => {
  const of = (scenario) => records.filter(({ record }) => record.scenario === scenario);
  const last = (scenario) => of(scenario).at(-1)?.record;
  const server = last('server');
  return {
    trial: options.trial,
    generatedAt: new Date().toISOString(),
    // The person who made the report, as git knows them; the e-mail stays out.
    runBy: tryRun('git', ['config', 'user.name'], { cwd: root }),
    ...describeCommit(),
    commitsOfRecords: [...new Set(records.map(({ record }) => record.commit))],
    components: describeComponents(),
    server: server ? { ...server.machine, docker: server.docker, images: server.images } : null,
    loadGenerator: last('api_load')?.machine ?? null,
    collectedOn: describeMachine(),
    scenarios: records.map(({ evidence, record }) => ({
      scenario: record.scenario,
      evidence,
      startedAt: record.startedAt ?? null,
      finishedAt: record.finishedAt,
      platform: record.machine.platform,
      os: record.machine.os,
      parameters: record.parameters ?? null,
    })),
  };
};

export const collect = (argv) => {
  const options = readOptions(argv, { note: { type: 'string' } });
  const { QUALITY_SERVICE_TOKEN: token, QUALITY_JWT_SECRET: jwtSecret } = readInstanceEnv();
  addSecret(token, jwtSecret);
  if (existsSync(accountsFile)) {
    addSecret(
      ...JSON.parse(readFileSync(accountsFile, 'utf8')).accounts.map(({ password }) => password)
    );
  }
  const cleaned = redactRaw(options.resultsDir);

  const all = readRecords(options.resultsDir);
  // Trial and full measurements never share a table, whatever folder a file was copied to.
  const records = all.filter(({ record }) => record.trial === options.trial);
  const environment = describeEnvironment(records, options);
  const warnings = [];
  if (all.length > records.length) {
    warnings.push(
      `Пропущено записів ${options.trial ? 'повних' : 'пробних'} запусків: ${all.length - records.length}.`
    );
  }
  if (environment.commitsOfRecords.length > 1) {
    warnings.push(`Записи зроблено на різних комітах: ${environment.commitsOfRecords.join(', ')}.`);
  }
  if (records.some(({ record }) => record.uncommittedChanges)) {
    warnings.push(
      'Частину перевірок запущено з незакоміченими змінами, тому коміт описує код не повністю.'
    );
  }
  if (options.note) warnings.push(options.note);
  if (!options.trial && records.some(({ record }) => isShorter(record))) {
    warnings.push(
      'Частину навантаження виміряно з іншими паузою, розігрівом або тривалістю, ніж типові.'
    );
  }
  if (!environment.server)
    warnings.push(`Ресурси сервера невідомі. На його машині: \`${run('server-info')}\`.`);

  const measured = records.flatMap(({ record }) => record.rows.map(toRow));
  const lost = measured.filter(
    ({ evidence_file: file }) => file && !existsSync(path.join(options.resultsDir, file))
  );
  if (lost.length) throw new Error(`Немає файла доказу: ${lost[0].evidence_file}`);
  const rows = addMissing(dropCovered(measured));
  const marked = options.trial
    ? rows.map((row) => ({
        ...row,
        notes: ['ПРОБНИЙ ЗАПУСК', row.notes].filter(Boolean).join('; '),
      }))
    : rows;

  const write = (name, text) => writeFileSync(path.join(options.resultsDir, name), redact(text));
  write('environment.json', `${JSON.stringify(environment, null, 2)}\n`);
  write('results.csv', toCsv(COLUMNS, marked));
  const summary = renderSummary({
    rows,
    trial: options.trial,
    warnings,
    authorReport: records.find(({ record }) => record.scenario === 'author_report')?.record,
  });
  write('summary.md', summary);
  // Everything in one file: the summary, the machines and the list of the tests.
  const machine = ({ os, cpuModel, logicalCpus, memoryGb, node }) =>
    `${os}; ${cpuModel}, логічних CPU ${logicalCpus}; памʼять ${memoryGb} ГБ; Node.js ${node}`;
  const { commit, server, loadGenerator, components } = environment;
  write(
    'quality.md',
    [
      summary.trimEnd(),
      '## Умови',
      [
        `- Коміт: ${commit}`,
        `- Дата (UTC): ${environment.generatedAt}`,
        `- Сервер: ${server ? machine(server) : 'невідомо'}`,
        `- Генератор навантаження: ${loadGenerator ? machine(loadGenerator) : 'невідомо'}`,
        `- Версії: ${Object.entries(components)
          .map(([name, version]) => `${name} ${version}`)
          .join(', ')}`,
      ].join('\n'),
      '## Хто і коли запускав',
      `Запустив: ${environment.runBy ?? 'невідомо'}. Час указано в UTC.`,
      table(
        ['Перевірка', 'Завершено', 'Машина', 'Доказ'],
        environment.scenarios
          .toSorted((a, b) => a.finishedAt.localeCompare(b.finishedAt))
          .map(({ scenario, finishedAt, platform, os, evidence, parameters }) => [
            parameters?.concurrentSessions
              ? `${scenario}, ${parameters.concurrentSessions} сеансів, повтор ${parameters.run}`
              : scenario,
            finishedAt.slice(0, 16).replace('T', ' '),
            platform === os ? platform : `${platform}, ${os}`,
            evidence,
          ])
      ),
      '## Усі тести програми',
      renderTests(records, options.resultsDir) || 'Ще не виконано.',
      '',
    ].join('\n\n')
  );
  if (cleaned.length) log(`Приховано чутливі дані у файлах: ${cleaned.join(', ')}`);
  warnings.forEach((text) => log(`Увага: ${text}`));
  log(`Готово: ${path.relative(root, options.resultsDir)}/ (рядків ${rows.length})`);
};
