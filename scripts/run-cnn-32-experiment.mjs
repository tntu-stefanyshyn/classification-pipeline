// Prepares and starts the 32-configuration experiment ({CSP, ASR, ICA, PCA} on/off × {SVM, CNN})
// on windows of a continuous recording. Every step that writes or costs money is a separate
// command, and without a command the script only prints the plan.
//
//   BACKEND_GRAPHQL_URL=https://<host>/graphql BACKEND_TOKEN=<access token> \
//     node scripts/run-cnn-32-experiment.mjs <command>
//
//   (none)                    read the technologies and print the plan; changes nothing
//   prepare <fileId>          create the experiment, its graph and settings; starts nothing
//   smoke <experimentId>      move it to computing and queue one run: CSP → PCA → CNN
//   run-all <experimentId>    queue the other 31, only after the smoke run trained the CNN
//   status <experimentId>     print the state of every run; changes nothing

const url = process.env.BACKEND_GRAPHQL_URL ?? 'http://localhost:4000/graphql';
const token = process.env.BACKEND_TOKEN;
const [command = 'plan', id] = process.argv.slice(2);

const CNN_CLASS = 'TemporalConvClassifier';
const EXPECTED_RUNS = 32;
const QUEUE = 'cloud';
const STAGES = [
  ['PREPROCESSING', ['CSP']],
  ['DATA_ENHANCEMENT', ['Приглушення короткочасних артефактів']],
  ['FEATURE_EXTRACTION', ['ICA']],
  ['DIMENSIONALITY_REDUCTION', ['PCA']],
  ['CLASSIFICATION', ['SVM', 'CNN']],
];
const SMOKE_PATH = 'CSP → PCA → CNN';
const graphSettings = {
  metrics: { accuracy: 0.31, f1: 0.31, rocAuc: 0.31, ntps: 0.07 },
  queues: [QUEUE],
  folds: 2,
  hyperOptimizationMinutesPerPipeline: 30,
  predictDataPercent: 20,
  windowSamples: 500,
  windowGapSamples: 500,
  samplingRateHz: 500,
};

const request = async (query, variables = {}) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.json();
  if (body.errors?.length) throw new Error(body.errors.map(({ message }) => message).join('; '));
  return body.data;
};

const selectStages = async () => {
  const { technologies } = await request('query { technologies { _id name stage } }');
  return STAGES.map(([stage, names]) => ({
    stage,
    technologyIds: names.map((name) => {
      const found = technologies.find((item) => item.stage === stage && item.name === name);
      if (!found) throw new Error(`Technology not found: ${stage} / ${name}`);
      return found._id;
    }),
  }));
};

const loadRuns = async (experimentId) => {
  const { pipelines } = await request(
    `query ($experimentId: ID!, $queue: ComputationQueue) {
      pipelines(experimentId: $experimentId, queue: $queue) {
        _id status statusMessage
        pathNodes { technology }
        computingResult { classifierClass classifierLibrary classifierLibraryVersion }
      }
    }`,
    { experimentId, queue: QUEUE }
  );
  return pipelines.map((run) => ({
    ...run,
    path: run.pathNodes.map(({ technology }) => technology).join(' → '),
  }));
};

const assertComplete = (runs) => {
  const paths = new Set(runs.map(({ path }) => path));
  if (runs.length !== EXPECTED_RUNS || paths.size !== EXPECTED_RUNS)
    throw new Error(`Expected ${EXPECTED_RUNS} different runs, got ${runs.length}/${paths.size}`);
};

const enqueue = (input) =>
  request(
    'mutation ($input: EnqueueExperimentRunsInput!) { enqueueExperimentRuns(input: $input) }',
    {
      input: { queue: QUEUE, ...input },
    }
  );

const commands = {
  plan: async () => {
    console.log(JSON.stringify({ url, stages: await selectStages(), graphSettings }, null, 2));
    console.log('Nothing was changed.');
  },
  prepare: async () => {
    const stages = await selectStages();
    const { createExperiment } = await request(
      'mutation ($input: CreateExperimentInput!) { createExperiment(input: $input) { _id } }',
      { input: { name: '32 configurations, 1D CNN, 1 s windows', fileId: id } }
    );
    const experimentId = createExperiment._id;
    console.log(`Experiment ${experimentId}`);
    await request(
      'mutation ($input: GenerateExperimentGraphInput!) { generateExperimentGraph(input: $input) { _id } }',
      { input: { _id: experimentId, stages } }
    );
    await request(
      'mutation ($input: UpdateExperimentInput!) { updateExperiment(input: $input) { _id } }',
      { input: { _id: experimentId, graphSettings, graphComputationMode: 'cloud' } }
    );
    console.log('Prepared; nothing is computing.');
  },
  smoke: async () => {
    await request(
      'mutation ($input: ChangeExperimentStatusInput!) { changeExperimentStatus(input: $input) }',
      { input: { experimentId: id, status: 'computing' } }
    );
    const runs = await loadRuns(id);
    assertComplete(runs);
    const run = runs.find(({ path }) => path === SMOKE_PATH);
    if (!run) throw new Error(`No run for ${SMOKE_PATH}`);
    await enqueue({ experimentId: id, pipelineId: run._id });
    console.log(`Queued ${SMOKE_PATH}: ${run._id}`);
  },
  'run-all': async () => {
    const runs = await loadRuns(id);
    assertComplete(runs);
    const smoke = runs.find(({ path }) => path === SMOKE_PATH);
    const used = smoke?.computingResult?.classifierClass ?? 'no result';
    if (smoke?.status !== 'completed' || !used.endsWith(CNN_CLASS))
      throw new Error(`The smoke run must be completed with ${CNN_CLASS}; got ${used}`);
    await enqueue({ experimentId: id, runAll: true });
    console.log('Queued the remaining runs.');
  },
  status: async () => {
    for (const run of await loadRuns(id))
      console.log(
        [run.status, run.path, run.computingResult?.classifierClass, run.statusMessage]
          .filter(Boolean)
          .join(' | ')
      );
  },
};

if (!Object.hasOwn(commands, command)) throw new Error(`Unknown command: ${command}`);
if (!token) throw new Error('BACKEND_TOKEN is required');
if (command !== 'plan' && !id) throw new Error(`${command} needs an id`);
await commands[command]();
