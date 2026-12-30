import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { buildSchema, parse, validate } from 'graphql';

import { addMissing, dropCovered, renderSummary } from '../checks/collect.mjs';
import { ACTIONS, summarize } from '../checks/load.mjs';
import { countClaims } from '../checks/queue.mjs';
import { parseTap, parseUnittest, pythonCoverage, summarizeGroup } from '../checks/regression.mjs';
import { parseObservations, summarizeObservations } from '../checks/usability.mjs';
import { readAnswer } from '../lib/api.mjs';
import { DOCUMENTS } from '../lib/documents.mjs';
import { readOptions, root } from '../lib/options.mjs';
import { checkRow, COLUMNS, parseCsv, toCsv, toRow } from '../lib/records.mjs';
import { addSecret, redact } from '../lib/redact.mjs';
import { median, percentile } from '../lib/stats.mjs';
import { createDataset } from '../lib/synthetic.mjs';

test('every document is valid for the schema of the backend', () => {
  const schema = buildSchema(readFileSync(path.join(root, 'backend/schema.gql'), 'utf8'));
  for (const [name, { query }] of Object.entries(DOCUMENTS)) {
    assert.deepEqual(validate(schema, parse(query)), [], name);
  }
});

test('percentiles use the nearest rank and the median the middle', () => {
  const values = Array.from({ length: 100 }, (_, index) => 100 - index);
  assert.equal(percentile(values, 50), 50);
  assert.equal(percentile(values, 95), 95);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([], 95), null);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('failed requests count in the error rate and not in the percentiles', () => {
  const requests = [
    { operation: 'open_experiment', ms: 10, error: null },
    { operation: 'open_experiment', ms: 20, error: null },
    { operation: 'open_experiment', ms: 30_000, error: { kind: 'timeout' } },
    { operation: 'open_experiment', ms: 1, error: { kind: 'graphql' } },
  ];
  const rows = summarize(requests, { sessions: 1, run: 1, durationSeconds: 2, evidence: 'raw/x' });
  const get = (operation, metric) =>
    rows.find((row) => row.operation === operation && row.metric === metric);
  assert.equal(get('open_experiment', 'response_time_p95').value, 20);
  assert.equal(get('open_experiment', 'response_time_p95').sample_count, 2);
  assert.equal(get('open_experiment', 'error_rate').value, 50);
  assert.equal(get('all', 'request_rate').value, 2);
  assert.equal(get('view_ranking', 'response_time_p50').status, 'not_run');
  rows.forEach(toRow);
});

test('an answer without the expected data is an error', () => {
  const kind = (status, body, check) => readAnswer(status, JSON.stringify(body), check).error?.kind;
  assert.equal(kind(200, { data: { a: 1 } }), undefined);
  assert.equal(kind(500, {}), 'http');
  assert.equal(kind(200, { errors: [{ message: 'x' }], data: null }), 'graphql');
  assert.equal(
    kind(200, { data: { a: 1 } }, () => 'немає'),
    'missing_data'
  );
});

test('the ranking check needs all scores and the expected best one', () => {
  const { check } = ACTIONS.find(({ operation }) => operation === 'view_ranking');
  const account = { pipelineCount: 2, bestScore: 0.1 };
  const pipelines = (...scores) => ({
    pipelines: scores.map((score) => ({ optimizationScores: score === null ? [] : [9, score] })),
  });
  assert.equal(check(pipelines(0.5, 0.1), account), null);
  assert.ok(check(pipelines(0.5, 0.2), account));
  assert.ok(check(pipelines(0.1, null), account));
  assert.ok(check(pipelines(0.1), account));
});

test('claims are counted as single, repeated and lost', () => {
  const claims = ['a', 'b', 'b'].map((runId) => ({ runId }));
  assert.deepEqual(countClaims(['a', 'b', 'c'], claims), {
    added: 3,
    claimedOnce: 1,
    duplicated: 1,
    lost: 1,
  });
});

test('TAP reports include nested, failed and skipped tests', () => {
  const report = parseTap(
    'ok 1 - a\n    ok 1 - nested\nnot ok 2 - b\nok 3 - c # SKIP later\n' +
      '# tests 4\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n'
  );
  assert.deepEqual(
    report.tests.map(({ result }) => result),
    ['passed', 'passed', 'failed', 'skipped']
  );
  assert.deepEqual([report.total, report.passed, report.failed, report.skipped], [4, 2, 1, 1]);
  assert.equal(parseTap('no summary'), null);
});

test('unittest reports give failed and skipped tests', () => {
  const counts = (text) => {
    const { total, passed, failed, skipped } = parseUnittest(text);
    return [total, passed, failed, skipped];
  };
  assert.deepEqual(counts('Ran 5 tests in 1s\n\nOK (skipped=2)\n'), [5, 3, 0, 2]);
  assert.deepEqual(
    counts('Ran 5 tests in 1s\n\nFAILED (failures=1, errors=1, expected failures=1)\n'),
    [5, 2, 2, 1]
  );
  assert.equal(parseUnittest('Traceback'), null);
});

test('Python coverage weighs the modules of the package and leaves the tests out', () => {
  const output =
    '  100    50%   aws_jobs.a   (/x/a.py)\n  300    90%   aws_jobs.b.c   (/x/c.py)\n   50   100%   test_a   (/t.py)\n';
  assert.equal(pythonCoverage(output).value, 80);
});

test('a test of a group that no longer exists is reported', () => {
  const reports = { backend: { tests: [{ name: 'x enforces the rules', result: 'passed' }] } };
  const group = summarizeGroup({ tests: { backend: ['* enforces the rules', 'gone'] } }, reports);
  assert.equal(group.passed, 1);
  assert.deepEqual(group.missing, ['backend: gone']);
});

test('usability gives the share of independent completions and the median time', () => {
  const header = 'participant_id,task,completed_independently,time_seconds,assistance\n';
  const rows = summarizeObservations(
    parseObservations(
      `${header}P01,find_best,yes,10,\nP02,find_best,no,30,підказка\nP03,find_best,no,,\n`
    )
  );
  const get = (metric) =>
    rows.find((row) => row.operation === 'find_best' && row.metric === metric);
  assert.deepEqual(
    [get('independent_share').value, get('independent_share').sample_count],
    [33.3, 3]
  );
  assert.deepEqual(
    [get('completion_time_median').value, get('completion_time_median').sample_count],
    [20, 2]
  );
  assert.ok(summarizeObservations([]).every((row) => row.status === 'not_run' && row.value === ''));
  assert.throws(() => parseObservations(`${header}Іван,find_best,yes,10,\n`), /P01/);
  assert.throws(() => parseObservations(`${header}P01,find_best,yes,,\n`), /час/);
});

test('CSV survives quotes, commas and new lines', () => {
  const row = toRow({ scenario: 'a,b', operation: '"x"', notes: 'два\nрядки', status: 'measured' });
  assert.deepEqual(parseCsv(toCsv(COLUMNS, [row])), [row]);
});

test('a check that was not run cannot have a value', () => {
  assert.throws(() => toRow({ status: 'not_run', value: 0 }));
  assert.equal(checkRow({}, false).status, 'fail');
});

test('missing checks are added as not_run without values', () => {
  const rows = addMissing([]);
  assert.ok(rows.every(({ status, value }) => status === 'not_run' && value === ''));
  assert.equal(rows.filter(({ scenario }) => scenario === 'api_load').length, 9);
  assert.equal(rows.filter(({ scenario }) => scenario === 'client').length, 15);
  const summary = renderSummary({ rows, trial: false, warnings: [] });
  assert.match(summary, /Ще не виміряно/);
});

test('a skipped step disappears when another record has it', () => {
  const step = (platform, status) =>
    toRow({ scenario: 'client', platform, operation: 'install', metric: 'criterion_met', status });
  const rows = [
    step('windows-x64', 'not_run'),
    step('linux-x64', 'not_run'),
    step('windows', 'pass'),
  ];
  assert.deepEqual(
    dropCovered(rows).map(({ platform }) => platform),
    ['linux-x64', 'windows']
  );
});

test('trial results cannot go to the folder of the full measurement', () => {
  assert.throws(() => readOptions(['--trial', '--results', 'quality-results']));
  assert.equal(path.basename(readOptions(['--trial']).resultsDir), 'quality-results-trial');
});

test('secrets, tokens and personal data are hidden', () => {
  addSecret('very-secret-value');
  const text = redact(
    'very-secret-value Bearer abcdef user@gmail.com /home/someone/x quality-a@example.test desktop@1.0.0'
  );
  assert.equal(
    text,
    '<secret> Bearer <secret> <email> /home/<user>/x quality-a@example.test desktop@1.0.0'
  );
});

test('the synthetic dataset is the same on every machine', () => {
  assert.equal(createDataset(), createDataset());
  assert.equal(createDataset().trim().split('\n').length, 121);
});
