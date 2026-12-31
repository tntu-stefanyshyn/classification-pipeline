// Starts an installed desktop client, waits until its window shows the sign-in form and closes it.
// Usage: node scripts/check-desktop-launch.mjs <executable> <log file>
import { writeFileSync } from 'node:fs';

import { launchClient } from '../quality/lib/clientApp.mjs';

const [executable, logFile] = process.argv.slice(2);
if (!executable || !logFile) {
  throw new Error('Usage: node scripts/check-desktop-launch.mjs <executable> <log file>');
}

const lines = [`Executable: ${executable}`];
let client;
try {
  // Fails when the client exits or opens no window within a minute.
  client = await launchClient(executable);
  lines.push(`Electron ${client.versions.electron}, Chrome ${client.versions.chrome}`);
  // The form needs no backend: it proves that the packaged interface was loaded and rendered.
  await client.page.waitFor('sign-in form', () =>
    Boolean(document.querySelector('form input[name=email]'))
  );
  lines.push('Result: the window opened and shows the sign-in form');
} catch (error) {
  lines.push(`Result: failed: ${error.message}`);
  // launchClient closes a client that did not start and attaches its output to the error.
  if (!client) lines.push('', 'Client output:', error.output ?? '');
  console.log(`::error title=Desktop launch::${error.message}`);
  process.exitCode = 1;
} finally {
  if (client) {
    await client.close();
    lines.push('', 'Client output:', client.output());
  }
  const log = `${lines.join('\n')}\n`;
  writeFileSync(logFile, log);
  console.log(log);
}
