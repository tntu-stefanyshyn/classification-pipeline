import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { log, readOptions, root } from '../lib/options.mjs';
import { evidencePath, parseCsv, saveRecord } from '../lib/records.mjs';
import { median, round } from '../lib/stats.mjs';
import { createDataset } from '../lib/synthetic.mjs';

export const TASKS = {
  create_experiment: 'створити експеримент',
  configure_pipeline: 'налаштувати конфігурацію конвеєра',
  find_best: 'знайти конфігурацію з найкращою оцінкою',
};

const formEvidence = evidencePath('usability', 'observations.csv');
const template = path.join(root, 'quality/usability/observations.csv');

/** Checks every line, because a typing error would silently change the share and the median. */
export const parseObservations = (text) => {
  const seen = new Set();
  return parseCsv(text).map((row, index) => {
    const fail = (message) => {
      throw new Error(`Форма, запис ${index + 1}: ${message}`);
    };
    const { participant_id: participant, task, completed_independently: answer } = row;
    if (!/^P\d{2,3}$/.test(participant ?? '')) fail('participant_id має вигляд P01');
    if (!Object.hasOwn(TASKS, task ?? '')) fail(`невідоме завдання «${task}»`);
    if (!['yes', 'no'].includes(answer)) fail('completed_independently: yes або no');
    const seconds = row.time_seconds ? Number(row.time_seconds) : null;
    if (seconds !== null && !(Number.isFinite(seconds) && seconds > 0)) fail('неправильний час');
    const independent = answer === 'yes';
    if (independent && seconds === null) fail('для виконаного завдання потрібен час');
    if (independent && row.assistance) fail('самостійне виконання не може мати допомоги');
    const key = `${participant}/${task}`;
    if (seen.has(key)) fail(`повтор ${key}`);
    seen.add(key);
    return { participant, task, independent, seconds };
  });
};

export const summarizeObservations = (observations) =>
  [...Object.keys(TASKS), 'all'].flatMap((task) => {
    const own = observations.filter((item) => task === 'all' || item.task === task);
    const times = own.map(({ seconds }) => seconds).filter((seconds) => seconds !== null);
    const share = own.length
      ? (own.filter(({ independent }) => independent).length / own.length) * 100
      : null;
    const row = (metric, value, unit, count, notes) => ({
      scenario: 'usability',
      // The client of any platform may be used, so the row does not claim one.
      platform: '',
      operation: task,
      metric,
      value: round(value, 1) ?? '',
      unit,
      sample_count: count,
      status: value === null ? 'not_run' : 'measured',
      notes: value === null ? 'немає спостережень' : notes,
      evidence_file: formEvidence,
    });
    return [
      row('independent_share', share, '%', own.length, 'частка від усіх спостережень'),
      row(
        'completion_time_median',
        median(times),
        's',
        times.length,
        'виконані завдання, також із допомогою'
      ),
    ];
  });

export const usability = (argv) => {
  const options = readOptions(argv);
  const form = path.join(options.resultsDir, formEvidence);
  const [action] = options.positionals;
  if (action === 'init') {
    mkdirSync(path.dirname(form), { recursive: true });
    if (existsSync(form)) log('Форма вже є, її не змінено.');
    else copyFileSync(template, form);
    writeFileSync(path.join(path.dirname(form), 'usability-dataset.csv'), createDataset());
    log(`Форма: ${path.relative(root, form)}; інструкція: quality/usability/instructions.uk.md`);
  } else if (action === 'summary') {
    if (!existsSync(form))
      throw new Error('Немає форми. Спочатку: npm run quality -- usability init');
    const observations = parseObservations(readFileSync(form, 'utf8'));
    const rows = summarizeObservations(observations);
    // Calculated from the form every time, so the previous summary may be replaced.
    saveRecord({ ...options, replace: true }, evidencePath('usability', 'summary.record.json'), {
      scenario: 'usability',
      participants: new Set(observations.map(({ participant }) => participant)).size,
      rows,
    });
    for (const { operation, metric, value, unit, sample_count: count } of rows) {
      log(`${operation} ${metric}: ${value === '' ? 'not_run' : `${value} ${unit}`} (n=${count})`);
    }
  } else throw new Error('Дія: usability init | summary');
};
