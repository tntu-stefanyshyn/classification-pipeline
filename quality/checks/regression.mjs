import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describeImage } from '../lib/environment.mjs';
import { dockerLimits, log, readOptions, root } from '../lib/options.mjs';
import { assertFree, checkRow, evidencePath, saveRecord, writeEvidence } from '../lib/records.mjs';
import { round } from '../lib/stats.mjs';

const IMAGE = 'eeg-quality-ci';
const groupsFile = path.join(root, 'quality/config/test-groups.json');
const metricsFile = path.join(root, 'test-metrics.csv');

const COVERAGE_NOTES = {
  node:
    'усі файли src: відсоток рядків кожного файлу (Node test coverage), зважений за його розміром; ' +
    'незавантажені тестами файли — 0 %',
  python: 'модулі aws_jobs, завантажені тестами (Python trace --missing); самі тести не враховано',
};

/** Names and results of the tests in a TAP report, nested ones included (as `# tests` counts). */
export const parseTap = (output) => {
  const tests = [...output.matchAll(/^ *(not )?ok \d+ - (.*?)(?: # (SKIP|TODO)\b.*)?\r?$/gm)].map(
    ([, failed, name, directive]) => ({
      name: name.replace(/\\([\\#])/g, '$1'),
      result: directive ? 'skipped' : failed ? 'failed' : 'passed',
    })
  );
  const count = (name) => Number(new RegExp(`^# ${name} (\\d+)`, 'm').exec(output)?.[1] ?? NaN);
  if (Number.isNaN(count('tests'))) return null;
  return {
    tests,
    total: count('tests'),
    passed: count('pass'),
    failed: count('fail') + count('cancelled'),
    skipped: count('skipped') + count('todo'),
  };
};

export const parseUnittest = (output) => {
  const total = Number(/^Ran (\d+) tests? in /m.exec(output)?.[1] ?? NaN);
  const verdict = /^(?:OK|FAILED)(?: \((.+)\))?\r?$/m.exec(output);
  if (Number.isNaN(total) || !verdict) return null;
  const count = (name) => Number(new RegExp(`\\b${name}=(\\d+)`).exec(verdict[1] ?? '')?.[1] ?? 0);
  // Every failed subtest is reported, so failures may outnumber the tests that failed.
  const failed = count('(?<!expected )failures') + count('errors') + count('unexpected successes');
  const skipped = count('skipped') + count('expected failures');
  // `unittest -v` prints the name first; the result may follow after the output of the test.
  const names = [...output.matchAll(/^(test_\w+) \(([\w.]+)\)/gm)].map(([, name, id]) =>
    id.endsWith(`.${name}`) ? id : `${id}.${name}`
  );
  return {
    tests: [],
    names: [...new Set(names)],
    total,
    passed: Math.max(0, total - failed - skipped),
    failed,
    skipped,
  };
};

const nodeCoverage = (output) => {
  const full = /^# full \w+ coverage: ([\d.]+)% \((\d+)\/(\d+) files/m.exec(output);
  const loaded = /^# all files\s*\|\s*([\d.]+)/m.exec(output);
  if (!full) return null;
  return {
    value: Number(full[1]),
    loadedFilesOnly: loaded ? Number(loaded[1]) : null,
    files: `${full[2]}/${full[3]}`,
    note: COVERAGE_NOTES.node,
  };
};

/** The runner of the repository omits `--missing`, so its summary shows 100 % for any module. */
export const pythonCoverage = (output) => {
  const modules = [...output.matchAll(/^\s*(\d+)\s+(\d+)%\s+(aws_jobs(?:\.\w+)*)\s+\(.+\)\r?$/gm)]
    .map(([, lines, percent, name]) => ({ name, lines: Number(lines), percent: Number(percent) }))
    .filter(({ lines }) => lines > 0);
  const lines = modules.reduce((sum, module) => sum + module.lines, 0);
  if (!lines) return null;
  const covered = modules.reduce((sum, module) => sum + module.lines * module.percent, 0) / 100;
  return {
    value: round((covered / lines) * 100),
    files: String(modules.length),
    modules,
    note: COVERAGE_NOTES.python,
  };
};

const pythonSuite = (pattern) => ({
  parse: parseUnittest,
  coverage: pythonCoverage,
  command: ({ ignoreDirs }) => [
    'python3',
    ['-m', 'trace', '--count', '--summary', '--missing', '--module']
      .concat(['-C', `/tmp/quality-trace-${pattern}`, `--ignore-dir=${ignoreDirs}`])
      .concat(['unittest', 'discover', '-v', '-s', 'aws-jobs/tests', '-p', `test_${pattern}*.py`]),
  ],
});
const nodeSuite = (workspace) => ({
  parse: parseTap,
  coverage: nodeCoverage,
  command: () => ['npm', ['run', 'test', '--workspace', workspace]],
});

const SUITES = {
  desktop: nodeSuite('desktop'),
  backend: nodeSuite('backend'),
  compute: pythonSuite('compute'),
  optimization: pythonSuite('optimization'),
};

/** Compares a name with a pattern in which `*` stands for any text. */
const matches = (pattern, name) => {
  const [start, ...rest] = pattern.split('*');
  if (!rest.length) return name === pattern;
  return name.startsWith(start) && name.length >= pattern.length - 1 && name.endsWith(rest.at(-1));
};

/** Results of the named tests; a name that no test has any more is reported, not skipped. */
export const summarizeGroup = ({ tests }, reports) => {
  const found = new Map();
  const missing = [];
  for (const [suite, patterns] of Object.entries(tests)) {
    for (const pattern of patterns) {
      const own = (reports[suite]?.tests ?? []).filter(({ name }) => matches(pattern, name));
      if (!own.length) missing.push(`${suite}: ${pattern}`);
      own.forEach((test) => found.set(`${suite}: ${test.name}`, test.result));
    }
  }
  const count = (result) => [...found.values()].filter((value) => value === result).length;
  return {
    names: [...found.keys()],
    total: found.size,
    passed: count('passed'),
    failed: count('failed'),
    skipped: count('skipped'),
    missing,
  };
};

const createRunner = (options) => {
  const run = (command, args) => {
    const result = spawnSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      // npm is npm.cmd on Windows and needs a shell there; the arguments are fixed above.
      shell: process.platform === 'win32' && command === 'npm',
    });
    if (result.error) throw new Error(`${command}: ${result.error.message}`);
    return result;
  };
  if (options.mode === 'host') return { run, environment: { mode: 'host' } };

  if (!options['skip-build']) {
    log(`Збираю образ ${IMAGE} з Dockerfile.ci (перший раз — до кількох хвилин)`);
    const build = run('docker', ['build', '--file', 'Dockerfile.ci', '--tag', IMAGE, '.']);
    if (build.status !== 0) throw new Error(`Образ не зібрано:\n${build.stderr.slice(-2000)}`);
  }
  const image = describeImage(IMAGE);
  if (!image) throw new Error(`Немає образу ${IMAGE}. Запустіть без --skip-build.`);
  return {
    run: (command, args) =>
      run('docker', ['run', '--rm', ...dockerLimits(options), IMAGE, command, ...args]),
    environment: { mode: 'docker', image },
  };
};

const countRows = (base, { total, passed, failed, skipped }, notes = '') =>
  Object.entries({
    tests_total: total,
    tests_passed: passed,
    tests_failed: failed,
    tests_skipped: skipped,
  }).map(([metric, value]) => ({
    ...base,
    metric,
    value,
    unit: 'count',
    sample_count: total,
    status: 'measured',
    notes,
  }));

const saveSuite = (
  options,
  name,
  { report, coverage, command, exitCode, seconds, environment }
) => {
  const evidence = evidencePath('regression', `${name}.log`);
  const base = {
    scenario: 'regression',
    operation: `${name}_tests`,
    run: 1,
    evidence_file: evidence,
  };
  const passed = exitCode === 0 && report?.failed === 0 && report.total > 0;
  saveRecord(options, evidencePath('regression', `${name}.record.json`), {
    scenario: 'regression',
    suite: name,
    command,
    environment,
    exitCode,
    seconds,
    coverage,
    tests: report?.tests,
    rows: [
      ...(report ? countRows(base, report) : []),
      checkRow(
        {
          ...base,
          sample_count: report?.total ?? '',
          notes: report ? `код завершення ${exitCode}` : 'звіт не розпізнано, див. журнал',
        },
        passed
      ),
      coverage
        ? {
            ...base,
            metric: 'line_coverage',
            value: coverage.value,
            unit: '%',
            sample_count: report?.total ?? '',
            status: 'measured',
            notes: `${coverage.note}; файлів: ${coverage.files}`,
          }
        : { ...base, metric: 'line_coverage', status: 'not_run', notes: 'немає даних покриття' },
      ...(coverage?.loadedFilesOnly
        ? [
            {
              ...base,
              metric: 'line_coverage_loaded_files',
              value: coverage.loadedFilesOnly,
              unit: '%',
              sample_count: report?.total ?? '',
              status: 'measured',
              notes: 'лише файли, завантажені тестами',
            },
          ]
        : []),
    ],
  });
  return passed;
};

const saveGroups = (options, reports) => {
  const groups = JSON.parse(readFileSync(groupsFile, 'utf8'));
  const summaries = Object.fromEntries(
    Object.entries(groups).map(([name, group]) => [
      name,
      { ...group, ...summarizeGroup(group, reports) },
    ])
  );
  // Functional correctness is everything that no access group lists.
  const access = new Set(
    Object.values(summaries).flatMap(({ kind, names }) => (kind === 'access' ? names : []))
  );
  const all = Object.entries(reports).flatMap(([suite, report]) =>
    report.tests.map(({ name, result }) => ({ name: `${suite}: ${name}`, result }))
  );
  const python = ['compute', 'optimization'].map((name) => reports[name]);
  const total = (isOwn, extra, key, result) =>
    all.filter((test) => isOwn(test.name) && (!result || test.result === result)).length +
    extra.reduce((sum, report) => sum + report[key], 0);
  const split = (isOwn, extra) => ({
    total: total(isOwn, extra, 'total'),
    passed: total(isOwn, extra, 'passed', 'passed'),
    failed: total(isOwn, extra, 'failed', 'failed'),
    skipped: total(isOwn, extra, 'skipped', 'skipped'),
    missing: [],
  });
  const totals = {
    functional: {
      description: 'усі тести чотирьох наборів, крім тестів доступу',
      ...split((name) => !access.has(name), python),
    },
    access_control: {
      description: 'усі тести доступу, кожен один раз',
      ...split((name) => access.has(name), []),
      missing: Object.values(summaries).flatMap(({ kind, missing }) =>
        kind === 'access' ? missing : []
      ),
    },
  };
  saveRecord(options, evidencePath('regression', 'groups.record.json'), {
    scenario: 'regression',
    groups: { ...totals, ...summaries },
    rows: Object.entries({ ...totals, ...summaries }).flatMap(([name, group]) => {
      const base = { scenario: 'test_groups', operation: name, run: 1, sample_count: group.total };
      const missing = group.missing.length
        ? `; не знайдено тестів: ${group.missing.join(', ')}`
        : '';
      return [
        ...countRows(base, group, group.description),
        checkRow(
          { ...base, notes: `${group.description}${missing}` },
          group.total > 0 && group.passed === group.total && !group.missing.length
        ),
      ];
    }),
  });
  return { ...totals, ...summaries };
};

const saveEnumeration = (options, runner) => {
  const script = 'quality/python/check_enumeration.py';
  const { status, stdout, stderr } = runner.run('python3', [script]);
  if (status !== 0) throw new Error(`${script}: ${stderr.slice(-1000)}`);
  const checks = JSON.parse(stdout.trim().split('\n').at(-1));
  const NOTES = {
    full_enumeration: 'повний перебір 2^m двійкових векторів',
    all_configurations: 'перебір усіх m допустимих конфігурацій',
  };
  saveRecord(options, evidencePath('regression', 'enumeration.record.json'), {
    scenario: 'optimization_enumeration',
    command: `python3 ${script}`,
    environment: runner.environment,
    checks,
    rows: Object.entries(checks).flatMap(([operation, check]) => {
      const base = {
        scenario: 'optimization_enumeration',
        operation,
        run: 1,
        sample_count: check.problems,
        notes: `${NOTES[operation]}, m від ${check.minConfigurations} до ${check.maxConfigurations}; тест ${check.test}`,
      };
      return [
        {
          ...base,
          metric: 'problems_checked',
          value: check.problems,
          unit: 'count',
          status: 'measured',
        },
        {
          ...base,
          metric: 'problems_matched',
          value: check.matched,
          unit: 'count',
          status: 'measured',
        },
        checkRow(base, check.testPassed && check.problems > 0 && check.matched === check.problems),
      ];
    }),
  });
  return checks;
};

export const regression = async (argv) => {
  const options = readOptions(argv, {
    mode: { type: 'string', default: 'docker' },
    'skip-build': { type: 'boolean' },
  });
  if (!['docker', 'host'].includes(options.mode)) throw new Error('--mode: docker або host');
  const names = [...Object.keys(SUITES), 'groups', 'enumeration'];
  names.forEach((name) => assertFree(options, evidencePath('regression', `${name}.record.json`)));

  const runner = createRunner(options);
  // The suites of the repository rewrite this tracked file; the container has its own copy.
  const metrics = options.mode === 'host' ? readFileSync(metricsFile) : null;
  const reports = {};
  let passed = true;
  try {
    const paths = runner.run('python3', [
      '-c',
      'import os, sysconfig, tempfile; print(os.pathsep.join([sysconfig.get_path(n) for n in ("stdlib", "platstdlib", "purelib", "platlib")] + [tempfile.gettempdir()]))',
    ]);
    if (paths.status !== 0) throw new Error(`python3: ${paths.stderr.slice(-500)}`);
    for (const [name, suite] of Object.entries(SUITES)) {
      const [command, args] = suite.command({ ignoreDirs: paths.stdout.trim() });
      log(`Набір ${name}: ${command} ${args[0] === '-m' ? '-m trace … unittest' : args.join(' ')}`);
      const startedAt = performance.now();
      const result = runner.run(command, args);
      const output = `${result.stdout}\n${result.stderr}`;
      writeEvidence(options, evidencePath('regression', `${name}.log`), output);
      const report = suite.parse(output);
      reports[name] = report ?? { tests: [], total: 0, passed: 0, failed: 0, skipped: 0 };
      const coverage = suite.coverage(output);
      const ok = saveSuite(options, name, {
        report,
        coverage,
        command: [command, ...args].join(' '),
        exitCode: result.status,
        seconds: round((performance.now() - startedAt) / 1000, 1),
        environment: runner.environment,
      });
      passed &&= ok;
      log(
        report
          ? `  усього ${report.total}, пройдено ${report.passed}, не пройдено ${report.failed}, ` +
              `пропущено ${report.skipped}, покриття рядків ${coverage?.value ?? '—'} %`
          : `  звіт не розпізнано (код ${result.status})`
      );
    }
    for (const [name, group] of Object.entries(saveGroups(options, reports))) {
      log(`Група ${name}: ${group.passed}/${group.total}`);
      if (group.missing.length) log(`  не знайдено тестів: ${group.missing.join('; ')}`);
      passed &&= group.passed === group.total && !group.missing.length;
    }
    for (const [name, { problems, matched }] of Object.entries(saveEnumeration(options, runner))) {
      log(`Оптимізація, ${name}: збігів ${matched} з ${problems}`);
      passed &&= matched === problems;
    }
  } finally {
    if (metrics) writeFileSync(metricsFile, metrics);
  }
  if (!passed) process.exitCode = 1;
};
