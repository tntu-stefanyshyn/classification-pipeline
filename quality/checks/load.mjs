import { monitorEventLoopDelay } from 'node:perf_hooks';

import { Api } from '../lib/api.mjs';
import { waitForServer } from '../lib/experiments.mjs';
import {
  forEachLimited,
  log,
  readOptions,
  requireServer,
  sleep,
  toPositiveInteger,
  toPositiveNumber,
} from '../lib/options.mjs';
import { platformId } from '../lib/environment.mjs';
import { assertFree, evidencePath, saveRecord, toCsv, writeEvidence } from '../lib/records.mjs';
import { addSecret } from '../lib/redact.mjs';
import { percentile, round } from '../lib/stats.mjs';
import { readAccounts } from './prepare.mjs';

export const FULL_PROFILE = { levels: '1,50,100', runs: 3, warmup: 120, duration: 300, pause: 3 };
const TRIAL_PROFILE = { levels: '1,5', runs: 1, warmup: 3, duration: 12, pause: 1 };

export const ALL = 'all';
export const PERCENTILE_NOTE =
  'перцентилі (найближчий ранг) — лише за успішними відповідями стабільної фази';

const lastScore = ({ optimizationScores }) => optimizationScores?.at(-1) ?? null;

/** What a user does in one iteration: the queries the desktop sends for the experiment page. */
export const ACTIONS = [
  {
    operation: 'open_experiment',
    document: 'experiment',
    variables: ({ experimentId }) => ({ _id: experimentId }),
    check: ({ experiment }, account) => {
      if (experiment?._id !== account.experimentId) return 'немає експерименту';
      return experiment.graph?.nodes?.length ? null : 'немає графа';
    },
  },
  {
    // The pipelines card: the runs of the selected queue with their statuses.
    operation: 'computation_status',
    document: 'pipelines',
    variables: ({ experimentId }) => ({ experimentId, queue: 'local' }),
    check: ({ pipelines }, account) => {
      if (pipelines?.length !== account.pipelineCount) return 'не всі конвеєри';
      return pipelines.every(({ status }) => status) ? null : 'немає статусу';
    },
  },
  {
    // The leaderboard: all runs with scores; the lowest score is the best.
    operation: 'view_ranking',
    document: 'pipelines',
    variables: ({ experimentId }) => ({ experimentId }),
    check: ({ pipelines }, account) => {
      if (pipelines?.length !== account.pipelineCount) return 'не всі конвеєри';
      if (pipelines.some((pipeline) => lastScore(pipeline) === null)) return 'немає оцінок';
      const best = pipelines.reduce((a, b) => (lastScore(b) < lastScore(a) ? b : a));
      return lastScore(best) === account.bestScore ? null : 'інша найкраща оцінка';
    },
  },
];

/** Turns the requests of one run into rows; `requests` holds only the stable phase. */
export const summarize = (requests, { sessions, run, durationSeconds, evidence, notes = '' }) => {
  const groups = [...ACTIONS.map(({ operation }) => operation), ALL];
  return groups.flatMap((operation) => {
    const own = requests.filter((item) => operation === ALL || item.operation === operation);
    const times = own.filter(({ error }) => !error).map(({ ms }) => ms);
    const failed = own.length - times.length;
    const row = (metric, value, unit, sampleCount, note) => ({
      scenario: 'api_load',
      concurrent_sessions: sessions,
      run,
      operation,
      metric,
      // Without a single request (or answer) the number is unknown, not zero.
      value: value ?? '',
      unit,
      sample_count: sampleCount,
      status: value === null ? 'not_run' : 'measured',
      notes: [notes, value === null ? 'немає вимірів' : note].filter(Boolean).join('; '),
      evidence_file: evidence,
    });
    return [
      row('requests', own.length, 'count', own.length),
      row('response_time_p50', round(percentile(times, 50)), 'ms', times.length, PERCENTILE_NOTE),
      row('response_time_p95', round(percentile(times, 95)), 'ms', times.length, PERCENTILE_NOTE),
      row('error_rate', own.length ? round((failed / own.length) * 100, 3) : null, '%', own.length),
      row('request_rate', round(own.length / durationSeconds, 3), 'requests/s', own.length),
    ];
  });
};

/** One active session: the actions one after another, then the pause, until `endAt`. */
const runSession = async ({ api, account, session, startAt, endAt, pauseMs, record }) => {
  await sleep(startAt - performance.now());
  while (performance.now() < endAt) {
    for (const { operation, document, variables, check } of ACTIONS) {
      if (performance.now() >= endAt) return;
      const answer = await api.send(document, variables(account), {
        check: (data) => check(data, account),
      });
      record({ session, operation, ...answer });
    }
    await sleep(pauseMs);
  }
};

const assertTokenOutlives = (token, seconds) => {
  const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  if (exp * 1000 < Date.now() + seconds * 1000) {
    throw new Error(
      'Токен доступу спливе до кінця повтору. Збільшіть ACCESS_TOKEN_TTL тестового сервера.'
    );
  }
};

/** Signs every session in before the measurement: signing in is not a part of the scenario. */
const signIn = async (server, accounts, timeoutMs, seconds) => {
  const api = new Api({ url: server, timeoutMs });
  const sessions = Array.from({ length: accounts.length });
  await forEachLimited(accounts, 4, async (account, index) => {
    const { email, password } = account;
    const { token } = await api.must('login', { email, password }, { timeoutMs: 120_000 });
    addSecret(token);
    assertTokenOutlives(token, seconds);
    sessions[index] = api.as(token);
  });
  return sessions;
};

const measure = async ({ server, accounts, level, run, profile, timeoutMs }) => {
  const { warmup, duration, pause } = profile;
  const own = accounts.slice(0, level);
  const sessions = await signIn(server, own, timeoutMs, warmup + duration + 60);
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const startedAt = new Date().toISOString();
  const origin = performance.now();
  const stableFrom = origin + warmup * 1000;
  const endAt = stableFrom + duration * 1000;
  const requests = [];
  await Promise.all(
    sessions.map((api, index) =>
      runSession({
        api,
        account: own[index],
        session: index + 1,
        // Spread over one iteration, so the sessions do not send their requests in step.
        startAt: origin + (index / level) * Math.min(pause, warmup) * 1000,
        endAt,
        pauseMs: pause * 1000,
        record: ({ startedAt: sentAt, ms, ...item }) =>
          requests.push({
            ...item,
            data: undefined,
            sentAtMs: round(sentAt - origin, 1),
            ms: round(ms),
            phase: sentAt >= stableFrom ? 'stable' : 'warmup',
          }),
      })
    )
  );
  delay.disable();
  return {
    startedAt,
    requests,
    generatorEventLoopDelayMs: {
      p99: round(delay.percentile(99) / 1e6),
      max: round(delay.max / 1e6),
    },
  };
};

const REQUEST_COLUMNS = [
  'phase',
  'session',
  'operation',
  'sent_at_ms',
  'ms',
  'http_status',
  'error',
];

const countErrors = (requests) => {
  const counts = {};
  for (const { error } of requests) if (error) counts[error.kind] = (counts[error.kind] ?? 0) + 1;
  return counts;
};

export const load = async (argv) => {
  const options = readOptions(argv, {
    levels: { type: 'string' },
    runs: { type: 'string' },
    warmup: { type: 'string' },
    duration: { type: 'string' },
    pause: { type: 'string' },
    timeout: { type: 'string' },
  });
  const server = requireServer(options);
  const defaults = options.trial ? TRIAL_PROFILE : FULL_PROFILE;
  const levels = (options.levels ?? defaults.levels)
    .split(',')
    .map((level) => toPositiveInteger(level.trim(), undefined, 'levels'));
  const runs = toPositiveInteger(options.runs, defaults.runs, 'runs');
  const profile = {
    warmup: toPositiveNumber(options.warmup, defaults.warmup, 'warmup'),
    duration: toPositiveNumber(options.duration, defaults.duration, 'duration'),
    pause: toPositiveNumber(options.pause, defaults.pause, 'pause'),
  };
  const timeoutMs = toPositiveNumber(options.timeout, 30, 'timeout') * 1000;

  const prepared = readAccounts(server);
  if (prepared.accounts.length < Math.max(...levels)) {
    throw new Error(
      `Підготовлено акаунтів: ${prepared.accounts.length}, а потрібно ${Math.max(...levels)}. ` +
        'Кожен сеанс має власний акаунт: npm run quality -- prepare --sessions <кількість>.'
    );
  }
  const plan = levels.flatMap((level) =>
    Array.from({ length: runs }, (_, index) => ({ level, run: index + 1 }))
  );
  const nameOf = ({ level, run }) => `sessions-${String(level).padStart(3, '0')}-run-${run}`;
  // Checked for the whole plan before the first minute of measuring.
  plan.forEach((item) => assertFree(options, evidencePath('load', `${nameOf(item)}.record.json`)));
  const { version } = await waitForServer(new Api({ url: server }));
  const minutes = (plan.length * (profile.warmup + profile.duration)) / 60;
  log(
    `Запусків: ${plan.length}, щонайменше ${round(minutes, 1)} хв без урахування входу в систему`
  );

  for (const item of plan) {
    const { level, run } = item;
    log(
      `Сеансів ${level}, повтор ${run}: розігрів ${profile.warmup} с, вимірювання ${profile.duration} с`
    );
    const accounts = prepared.accounts;
    const measured = await measure({ server, accounts, level, run, profile, timeoutMs });
    const stable = measured.requests.filter(({ phase }) => phase === 'stable');
    const evidence = evidencePath('load', `${nameOf(item)}.csv`);
    const rows = summarize(stable, {
      sessions: level,
      run,
      durationSeconds: profile.duration,
      evidence,
    });
    writeEvidence(
      options,
      evidence,
      toCsv(
        REQUEST_COLUMNS,
        measured.requests.map(({ sentAtMs, status, error, ...request }) => ({
          ...request,
          sent_at_ms: sentAtMs,
          http_status: status,
          error: error ? `${error.kind}: ${error.message}` : '',
        }))
      )
    );
    saveRecord(options, evidencePath('load', `${nameOf(item)}.record.json`), {
      scenario: 'api_load',
      startedAt: measured.startedAt,
      server: { url: new URL(server).origin, version },
      parameters: {
        concurrentSessions: level,
        run,
        ...profile,
        timeoutSeconds: timeoutMs / 1000,
        pipelinesPerExperiment: prepared.configurations,
      },
      percentiles: PERCENTILE_NOTE,
      errorsByKind: countErrors(stable),
      requestsInWarmup: measured.requests.length - stable.length,
      generatorEventLoopDelayMs: measured.generatorEventLoopDelayMs,
      generator: platformId,
      rows,
    });
    const total = rows.filter(({ operation }) => operation === ALL);
    const show = (metric) => total.find((row) => row.metric === metric).value;
    log(
      `  запитів ${show('requests')}, p50 ${show('response_time_p50')} мс, ` +
        `p95 ${show('response_time_p95')} мс, помилок ${show('error_rate')} %, ${show('request_rate')} запитів/с`
    );
  }
};
