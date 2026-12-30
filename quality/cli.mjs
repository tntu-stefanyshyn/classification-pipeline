const COMMANDS = {
  instance: ['./checks/instance.mjs', 'instance', 'тестовий екземпляр: up | down | status | logs'],
  prepare: ['./checks/prepare.mjs', 'prepare', 'акаунти, експерименти й рейтинги для навантаження'],
  load: ['./checks/load.mjs', 'load', 'час відповіді API за 1, 50 і 100 сеансів'],
  queue: ['./checks/queue.mjs', 'queue', 'видача завдань черги паралельним виконавцям'],
  recovery: ['./checks/recovery.mjs', 'recovery', 'повторне виконання після переривання'],
  regression: ['./checks/regression.mjs', 'regression', 'наявні тести, покриття, групи тестів'],
  client: ['./checks/client.mjs', 'client', 'збирання, встановлення й запуск клієнта'],
  'client-docker': ['./checks/clientDocker.mjs', 'clientDocker', 'локальне обчислення з клієнта'],
  usability: [
    './checks/usability.mjs',
    'usability',
    'форма й підсумок спостережень: init | summary',
  ],
  'server-info': ['./checks/serverInfo.mjs', 'serverInfo', 'ресурси машини тестового сервера'],
  'author-report': [
    './checks/authorReport.mjs',
    'authorReport',
    'підтвердження автора з config/author-report.json',
  ],
  collect: ['./checks/collect.mjs', 'collect', 'results.csv, environment.json і summary.md'],
};

const [name, ...argv] = process.argv.slice(2);
if (!Object.hasOwn(COMMANDS, name ?? '')) {
  console.log('npm run quality -- <команда> [параметри]\n');
  for (const [command, [, , description]] of Object.entries(COMMANDS)) {
    console.log(`  ${command.padEnd(14)} ${description}`);
  }
  console.log('\nПараметри та приклади: quality/README.md');
  process.exit(name ? 2 : 0);
}

const [file, exported] = COMMANDS[name];
try {
  await (await import(file))[exported](argv);
} catch (error) {
  console.error(`Помилка: ${error.message}`);
  process.exitCode = 1;
}
