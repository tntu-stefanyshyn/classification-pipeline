import { describeDocker, describeImage, describeMachine } from '../lib/environment.mjs';
import { log, readOptions } from '../lib/options.mjs';
import { evidencePath, saveRecord } from '../lib/records.mjs';

/** Run on the machine of the test server: the API does not tell its resources. */
export const serverInfo = (argv) => {
  const options = readOptions(argv);
  const docker = describeDocker();
  saveRecord(options, evidencePath('server', 'server.record.json'), {
    scenario: 'server',
    docker,
    images: docker
      ? ['eeg-quality-backend', 'eeg-quality-aws-jobs', 'mongo:9.0']
          .map(describeImage)
          .filter(Boolean)
      : [],
    rows: [],
  });
  const { os, logicalCpus, memoryGb } = describeMachine();
  log(`Сервер: ${os}, логічних CPU ${logicalCpus}, памʼять ${memoryGb} ГБ`);
};
