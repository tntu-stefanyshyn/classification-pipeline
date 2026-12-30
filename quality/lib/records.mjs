import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describeCommit, describeMachine, platformId } from './environment.mjs';
import { redact } from './redact.mjs';

export const COLUMNS = [
  'scenario',
  'platform',
  'concurrent_sessions',
  'run',
  'operation',
  'metric',
  'value',
  'unit',
  'sample_count',
  'status',
  'notes',
  'evidence_file',
];
export const STATUSES = ['pass', 'fail', 'measured', 'not_run'];

export const toRow = (row) => {
  const unknown = Object.keys(row).filter((name) => !COLUMNS.includes(name));
  if (unknown.length) throw new Error(`Невідомі стовпці: ${unknown.join(', ')}`);
  if (!STATUSES.includes(row.status)) throw new Error(`Невідомий статус: ${row.status}`);
  if (row.status === 'not_run' && row.value !== undefined && row.value !== '') {
    throw new Error('Невиконана перевірка не може мати значення.');
  }
  return Object.fromEntries(COLUMNS.map((name) => [name, row[name] ?? '']));
};

/** A row for a check with a criterion: 1 when it is met. */
export const checkRow = (row, passed) => ({
  metric: 'criterion_met',
  unit: 'bool',
  ...row,
  value: passed ? 1 : 0,
  status: passed ? 'pass' : 'fail',
});

const escapeCell = (value) => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
export const toCsv = (columns, rows) =>
  [columns, ...rows.map((row) => columns.map((name) => row[name] ?? ''))]
    .map((cells) => `${cells.map(escapeCell).join(',')}\n`)
    .join('');

export const parseCsv = (text) => {
  const rows = [];
  let cells = [''];
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character !== '"') cells[cells.length - 1] += character;
      else if (source[index + 1] === '"') {
        cells[cells.length - 1] += '"';
        index += 1;
      } else quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === ',') cells.push('');
    else if (character === '\n') {
      rows.push(cells);
      cells = [''];
    } else if (character !== '\r') cells[cells.length - 1] += character;
  }
  if (cells.length > 1 || cells[0] !== '') rows.push(cells);
  const [header = [], ...body] = rows;
  return body
    .filter((row) => row.some((cell) => cell.trim() !== ''))
    .map((row) =>
      Object.fromEntries(header.map((name, index) => [name.trim(), (row[index] ?? '').trim()]))
    );
};

/** Files are named from the results folder with forward slashes on every platform. */
export const evidencePath = (...parts) => ['raw', ...parts].join('/');

export const writeEvidence = (options, evidence, text) => {
  const file = path.join(options.resultsDir, evidence);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, redact(text));
};

/** Stops before a long measurement when its result would replace an earlier one. */
export const assertFree = (options, evidence) => {
  if (options.trial || options.replace) return;
  if (existsSync(path.join(options.resultsDir, evidence))) {
    throw new Error(`${evidence} уже існує. Додайте --replace, щоб замінити попередній результат.`);
  }
};

/**
 * Stores one record: what was run, where, and the rows it adds to results.csv. The rows point to
 * the record itself unless they name another evidence file.
 */
export const saveRecord = (options, evidence, record) => {
  assertFree(options, evidence);
  const rows = record.rows.map((row) =>
    toRow({ platform: platformId, evidence_file: evidence, ...row })
  );
  const full = {
    schema: 1,
    trial: options.trial,
    ...describeCommit(),
    machine: describeMachine(),
    ...record,
    finishedAt: new Date().toISOString(),
    rows,
  };
  writeEvidence(options, evidence, `${JSON.stringify(full, null, 2)}\n`);
  return full;
};

export const readRecords = (resultsDir) => {
  const rawDir = path.join(resultsDir, 'raw');
  if (!existsSync(rawDir)) return [];
  return readdirSync(rawDir, { recursive: true })
    .map((name) => String(name).split(path.sep).join('/'))
    .filter((name) => name.endsWith('.record.json'))
    .sort()
    .map((name) => ({
      evidence: evidencePath(name),
      record: JSON.parse(readFileSync(path.join(rawDir, name), 'utf8')),
    }));
};
