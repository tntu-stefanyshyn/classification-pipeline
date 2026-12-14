import { DEFAULT_NODE_TYPE, DEFAULT_STAGE } from '../constants/graph';
import type { FlatGraphNode, TechnologyIndex } from '../ExperimentGraphConstructor.types';
import { settingsMapToInput } from './settings';
import { getTechnologyStorageLabel, resolveTechnology } from './technology';

/** The node as updateExperiment takes it: storage label, technology name, settings list. */
export const toGraphNodeInput = (node: FlatGraphNode, technologyIndex: TechnologyIndex) => {
  const stage = node.stage ?? DEFAULT_STAGE;
  const resolvedTechnology = resolveTechnology(technologyIndex, stage, node.technology, node.label);
  const technologyName = resolvedTechnology?.name ?? node.technology ?? node.label ?? '';
  const label =
    getTechnologyStorageLabel(resolvedTechnology) || node.label || node.technology || '';
  return {
    _id: node._id,
    label,
    technology: technologyName,
    stage,
    type: node.type ?? DEFAULT_NODE_TYPE,
    parentId: node.parentId ?? null,
    settings: settingsMapToInput(resolvedTechnology, node.settings),
  };
};
