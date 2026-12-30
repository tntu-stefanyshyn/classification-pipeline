import { readFileSync } from 'node:fs';
import path from 'node:path';

import { log, readOptions, root } from '../lib/options.mjs';
import { checkRow, evidencePath, saveRecord } from '../lib/records.mjs';

/**
 * Adds what the author saw outside these checks. The rows name their source, so they cannot be
 * taken for an automatic check, and they carry no numbers.
 */
export const authorReport = (argv) => {
  const options = readOptions(argv);
  const { source, client, usability } = JSON.parse(
    readFileSync(path.join(root, 'quality/config/author-report.json'), 'utf8')
  );
  saveRecord({ ...options, replace: true }, evidencePath('author', 'report.record.json'), {
    scenario: 'author_report',
    source,
    // The computers of the participants are not known; this one was not among them.
    machine: { platform: 'не записано', os: 'не записано' },
    usability,
    rows: Object.entries(client).flatMap(([platform, steps]) =>
      steps.map((operation) =>
        checkRow(
          {
            scenario: 'client',
            platform,
            operation,
            notes: source,
          },
          true
        )
      )
    ),
  });
  log('Підтвердження автора додано. Оновіть звіт: npm run quality -- collect');
};
