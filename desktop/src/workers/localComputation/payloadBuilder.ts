import type { ClaimExperimentRunMutation } from '../../graphql/mutations/generated/claimExperimentRun';
import type { ExperimentForRunQuery } from '../../graphql/queries/generated/experimentForRun';
import type { HandlerPayload } from './types';

type ClaimedRun = NonNullable<ClaimExperimentRunMutation['claimExperimentRun']> & {
  executionId: string;
};
type ExperimentSnapshot = NonNullable<ExperimentForRunQuery['experiment']>;

/** Inside a container localhost is the container itself; other addresses work from both sides. */
export const toContainerUrl = (endpoint: string) => {
  const url = new URL(endpoint);
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    url.hostname = 'host.docker.internal';
  }
  return url.toString();
};

export const buildHandlerPayload = (
  run: ClaimedRun,
  experiment: ExperimentSnapshot,
  endpoint: string
): HandlerPayload => {
  const nodes = experiment.graph?.nodes ?? [];
  if (nodes.length === 0) {
    throw new Error('Experiment graph is empty');
  }

  const nodeMap = new Map(nodes.map((node) => [node._id, node]));
  const pathNodes = run.pathNodeIds.map((nodeId) => nodeMap.get(nodeId) ?? null);
  if (pathNodes.some((node) => !node)) {
    throw new Error('Graph path nodes are missing');
  }

  return {
    backend_url: toContainerUrl(endpoint),
    pipelineId: run._id,
    executionId: run.executionId,
    experiment_id: run.experimentId,
    queue: run.queue,
    file_id: experiment.fileId ?? null,
    path: pathNodes.map((node) => ({
      node_id: String(node?._id ?? ''),
      stage: String(node?.stage ?? ''),
      technology: String(node?.technology ?? ''),
      settings: (node?.settings ?? []).map((setting) => ({
        key: String(setting.key ?? ''),
        value: String(setting.value ?? ''),
      })),
    })),
  };
};
