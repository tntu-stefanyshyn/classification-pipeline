import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Kind, parse, print, visit } from 'graphql';

import { root } from './options.mjs';

const client = (file) => `desktop/src/graphql/${file}.graphql`;

/** The documents of the desktop app; only what the app does not send is defined here. */
export const DOCUMENT_FILES = {
  register: client('mutations/register'),
  login: client('mutations/login'),
  technologies: client('queries/technologies'),
  signedUploadUrl: client('queries/signedUpload'),
  createUploadedFile: client('mutations/createUploadedFile'),
  createExperiment: client('mutations/createExperiment'),
  generateExperimentGraph: client('mutations/generateExperimentGraph'),
  updateExperiment: client('mutations/updateExperiment'),
  changeExperimentStatus:
    'desktop/src/components/experiments/ChangeExperimentStatusButton/graphql/mutations/ChangeExperimentStatus.graphql',
  experiment: client('queries/experiment'),
  pipelines: client('queries/pipelines'),
  enqueueExperimentRuns: client('mutations/enqueueExperimentRuns'),
  stopExperimentRun: client('mutations/stopExperimentRun'),
  optimizeExperimentRuns: client('queries/optimizeExperimentRuns'),
  serverInfo: client('queries/serverInfo'),
  claimExperimentRun: client('mutations/claimExperimentRun'),
  failExperimentRun: client('mutations/failExperimentRun'),
  completePipeline: 'quality/graphql/completePipeline.graphql',
};

// Apollo Client adds `__typename` to every nested selection, so the answers have the same size.
const withTypenames = (document) =>
  visit(document, {
    SelectionSet(node, _key, parent) {
      if (parent?.kind === Kind.OPERATION_DEFINITION) return undefined;
      const typename = { kind: Kind.FIELD, name: { kind: Kind.NAME, value: '__typename' } };
      return { ...node, selections: [...node.selections, typename] };
    },
  });

const load = (file) => {
  const document = parse(readFileSync(path.join(root, file), 'utf8'));
  const operation = document.definitions.find(({ kind }) => kind === Kind.OPERATION_DEFINITION);
  return { operationName: operation.name.value, query: print(withTypenames(document)) };
};

export const DOCUMENTS = Object.fromEntries(
  Object.entries(DOCUMENT_FILES).map(([name, file]) => [name, load(file)])
);
