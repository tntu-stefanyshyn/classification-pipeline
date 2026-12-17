import { ClassificationStage } from '../graphql';
import { classificationStages } from '../constants/stages';
import { getMessages, localeService, type AppLocale } from '../../../../i18n';
import type { FlatGraphNode } from '../ExperimentGraphConstructor.types';
import { collectDescendantIds } from './graph';

/**
 * Operations on the graph draft of the constructor. Adding, editing and deleting a node change
 * only the draft (a list of nodes held by the page); the graph is written by a separate save,
 * after validateGraphForSave has passed. Every operation returns a new list and never changes
 * the list it was given, so a rejected operation leaves the draft as it was.
 */

export type DraftErrorCode =
  | 'experimentLocked'
  | 'parentNotFound'
  | 'parentIsClassification'
  | 'stageBeforeParent'
  | 'technologyRequired'
  | 'technologyStageMismatch'
  | 'requiredSettingMissing'
  | 'duplicateId'
  | 'nodeNotFound'
  | 'classificationWithChildren'
  | 'stageAfterChildren'
  | 'leafWithoutClassification'
  | 'parentBecomesUnclassifiedLeaf'
  | 'selfParent'
  | 'cycle';

export type DraftError = {
  code: DraftErrorCode;
  message: string;
  /** Ids of the nodes the error is about, when there are any. */
  nodeIds?: string[];
};

export type DraftFailure = { ok: false; error: DraftError };
export type DraftResult<T = object> = ({ ok: true; nodes: FlatGraphNode[] } & T) | DraftFailure;
export type GraphCheckResult = { ok: true } | DraftFailure;

export type RequiredSetting = { key: string; label: string };

export type DraftOptions = {
  /** The experiment is locked (computations started): every change is refused. */
  locked?: boolean;
  locale?: AppLocale;
};

export type AddDraftNodeInput = {
  parentId: string | null;
  node: Omit<FlatGraphNode, 'parentId'>;
  /** Settings of the node's technology that must have a value. */
  requiredSettings?: RequiredSetting[];
  /**
   * The stage the node's technology belongs to (null: the technology is not known). When it is
   * given, it must be the node's stage: a technology is compatible only with its own stage.
   */
  technologyStage?: ClassificationStage | null;
};

export type UpdateDraftNodeInput = {
  nodeId: string;
  /** A label left out keeps the node's current label. */
  changes: Pick<FlatGraphNode, 'stage' | 'technology' | 'settings'> & { label?: string };
  requiredSettings?: RequiredSetting[];
  /** The stage the node's technology belongs to, as in AddDraftNodeInput. */
  technologyStage?: ClassificationStage | null;
};

const stageIndex = (stage?: ClassificationStage | null) =>
  stage ? classificationStages.indexOf(stage) : -1;

const draftMessages = (locale?: AppLocale) =>
  getMessages(locale ?? localeService.getLocale()).graph.constructor.draftErrors;

const fail = (code: DraftErrorCode, message: string, nodeIds?: string[]): DraftFailure => ({
  ok: false,
  error: nodeIds ? { code, message, nodeIds } : { code, message },
});

const nodeName = (node: FlatGraphNode | undefined, fallbackId: string) =>
  node?.label || node?.technology || fallbackId;

const checkNodeData = (
  node: Pick<FlatGraphNode, 'technology' | 'settings' | 'stage'>,
  requiredSettings: RequiredSetting[] | undefined,
  technologyStage: ClassificationStage | null | undefined,
  locale?: AppLocale
): DraftFailure | null => {
  const messages = draftMessages(locale);
  if (!node.technology?.trim()) {
    return fail('technologyRequired', messages.technologyRequired);
  }
  if (technologyStage !== undefined && technologyStage !== node.stage) {
    return fail('technologyStageMismatch', messages.technologyStageMismatch(node.technology));
  }
  const missing = (requiredSettings ?? []).find(
    (setting) => !(node.settings?.[setting.key] ?? '').trim()
  );
  if (missing) {
    return fail('requiredSettingMissing', messages.requiredSettingMissing(missing.label));
  }
  return null;
};

/**
 * Adds a node under parentId (null: a root node). The parent must be in the draft and must not
 * be a classification node, the node's stage must be the parent's stage or a later one (two
 * nodes of the same stage may follow each other), and the technology must belong to the
 * node's stage.
 */
export const addDraftNode = (
  nodes: FlatGraphNode[],
  input: AddDraftNodeInput,
  options: DraftOptions = {}
): DraftResult => {
  const messages = draftMessages(options.locale);
  if (options.locked) return fail('experimentLocked', messages.experimentLocked);

  const { parentId, node } = input;
  if (nodes.some((item) => item._id === node._id)) {
    return fail('duplicateId', messages.duplicateId, [node._id]);
  }

  if (parentId) {
    const parent = nodes.find((item) => item._id === parentId);
    if (!parent) return fail('parentNotFound', messages.parentNotFound, [parentId]);
    if (parent.stage === ClassificationStage.CLASSIFICATION) {
      return fail('parentIsClassification', messages.parentIsClassification, [parentId]);
    }
    if (stageIndex(node.stage) < stageIndex(parent.stage)) {
      return fail('stageBeforeParent', messages.stageBeforeParent, [parentId]);
    }
  }

  const dataError = checkNodeData(
    node,
    input.requiredSettings,
    input.technologyStage,
    options.locale
  );
  if (dataError) return dataError;

  return { ok: true, nodes: [...nodes, { ...node, parentId }] };
};

/**
 * Changes the stage, technology and settings of a node. The stage must stay between the
 * parent's stage and the stages of the node's children, and a node with children cannot
 * become a classification node.
 */
export const updateDraftNode = (
  nodes: FlatGraphNode[],
  input: UpdateDraftNodeInput,
  options: DraftOptions = {}
): DraftResult => {
  const messages = draftMessages(options.locale);
  if (options.locked) return fail('experimentLocked', messages.experimentLocked);

  const target = nodes.find((item) => item._id === input.nodeId);
  if (!target) return fail('nodeNotFound', messages.nodeNotFound, [input.nodeId]);

  const nextStage = input.changes.stage;
  const parent = target.parentId ? nodes.find((item) => item._id === target.parentId) : undefined;
  if (parent && stageIndex(nextStage) < stageIndex(parent.stage)) {
    return fail('stageBeforeParent', messages.stageBeforeParent, [parent._id]);
  }

  const children = nodes.filter((item) => item.parentId === target._id);
  if (children.length > 0 && nextStage === ClassificationStage.CLASSIFICATION) {
    return fail('classificationWithChildren', messages.classificationWithChildren, [target._id]);
  }
  const earlierChild = children.find((child) => stageIndex(child.stage) < stageIndex(nextStage));
  if (earlierChild) {
    return fail('stageAfterChildren', messages.stageAfterChildren, [earlierChild._id]);
  }

  const dataError = checkNodeData(
    input.changes,
    input.requiredSettings,
    input.technologyStage,
    options.locale
  );
  if (dataError) return dataError;

  return {
    ok: true,
    nodes: nodes.map((item) =>
      item._id === target._id
        ? { ...item, ...input.changes, label: input.changes.label ?? item.label }
        : item
    ),
  };
};

/**
 * Removes a node and its whole branch (every descendant): a child cannot stay without its
 * parent. Other branches stay. The removal is refused when the node's parent would be left
 * without children while it is not a classification node, because that branch would then end
 * without a classification. A node directly under the shared EEG input has no parent node and
 * can always be removed. nextActiveId is the parent of the removed node, the node to select
 * afterwards.
 */
export const removeDraftNode = (
  nodes: FlatGraphNode[],
  nodeId: string,
  options: DraftOptions = {}
): DraftResult<{ removedIds: string[]; nextActiveId: string | null }> => {
  const messages = draftMessages(options.locale);
  if (options.locked) return fail('experimentLocked', messages.experimentLocked);

  const target = nodes.find((item) => item._id === nodeId);
  if (!target) return fail('nodeNotFound', messages.nodeNotFound, [nodeId]);

  const parent = target.parentId ? nodes.find((item) => item._id === target.parentId) : undefined;
  if (
    parent &&
    parent.stage !== ClassificationStage.CLASSIFICATION &&
    !nodes.some((item) => item.parentId === parent._id && item._id !== target._id)
  ) {
    return fail(
      'parentBecomesUnclassifiedLeaf',
      messages.parentBecomesUnclassifiedLeaf(nodeName(parent, parent._id)),
      [parent._id]
    );
  }

  const removed = collectDescendantIds(nodes, nodeId);
  return {
    ok: true,
    nodes: nodes.filter((item) => !removed.has(item._id)),
    removedIds: nodes.filter((item) => removed.has(item._id)).map((item) => item._id),
    nextActiveId: target.parentId ?? null,
  };
};

/**
 * First save check: every leaf (a node that no node names as its parent) is a classification
 * node, so every path of the graph ends with a classification. An empty graph has no leaves.
 */
export const validateLeafClassification = (
  nodes: FlatGraphNode[],
  locale?: AppLocale
): GraphCheckResult => {
  const parentIds = new Set(nodes.map((node) => node.parentId).filter(Boolean));
  const leaves = nodes.filter(
    (node) => !parentIds.has(node._id) && node.stage !== ClassificationStage.CLASSIFICATION
  );
  if (leaves.length === 0) return { ok: true };
  return fail(
    'leafWithoutClassification',
    draftMessages(locale).leafWithoutClassification(
      leaves.map((node) => nodeName(node, node._id)).join(', ')
    ),
    leaves.map((node) => node._id)
  );
};

/**
 * Second save check: the construction rules the backend applies on save (GraphManager):
 * unique ids, an existing parent that is not the node itself and not a classification node,
 * a stage not earlier than the parent's, and no cycles.
 */
export const validateGraphRules = (
  nodes: FlatGraphNode[],
  locale?: AppLocale
): GraphCheckResult => {
  const messages = draftMessages(locale);
  const byId = new Map<string, FlatGraphNode>();
  for (const node of nodes) {
    if (byId.has(node._id)) return fail('duplicateId', messages.duplicateId, [node._id]);
    byId.set(node._id, node);
  }

  for (const node of nodes) {
    if (!node.parentId) continue;
    if (node.parentId === node._id) {
      return fail('selfParent', messages.selfParent(nodeName(node, node._id)), [node._id]);
    }
    const parent = byId.get(node.parentId);
    if (!parent) return fail('parentNotFound', messages.parentNotFound, [node._id]);
    if (parent.stage === ClassificationStage.CLASSIFICATION) {
      return fail('parentIsClassification', messages.parentIsClassification, [node._id]);
    }
    if (stageIndex(node.stage) < stageIndex(parent.stage)) {
      return fail('stageBeforeParent', messages.stageBeforeParent, [node._id]);
    }
  }

  // Each node has one parent at most, so a cycle is a parent chain that comes back to a node
  // already seen on the same walk.
  const acyclic = new Set<string>();
  for (const startId of byId.keys()) {
    const chain: string[] = [];
    let currentId: string | null | undefined = startId;
    while (currentId && !acyclic.has(currentId)) {
      const seenAt = chain.indexOf(currentId);
      if (seenAt >= 0) {
        const cycleIds = [currentId, ...chain.slice(seenAt).reverse()];
        return fail(
          'cycle',
          messages.cycle(cycleIds.map((id) => nodeName(byId.get(id), id)).join(' → ')),
          cycleIds.slice(1)
        );
      }
      chain.push(currentId);
      currentId = byId.get(currentId)?.parentId;
    }
    chain.forEach((id) => acyclic.add(id));
  }

  return { ok: true };
};

/** The checks of the save action, in order: the leaves first, then the construction rules. */
export const validateGraphForSave = (
  nodes: FlatGraphNode[],
  locale?: AppLocale
): GraphCheckResult => {
  const leaves = validateLeafClassification(nodes, locale);
  if (!leaves.ok) return leaves;
  return validateGraphRules(nodes, locale);
};

/**
 * Compares two node lists by what is saved: ids, parents, stages, technologies, types and
 * settings. Labels are left out, because the draft shows display names and the saved graph
 * may hold storage labels of the same technology.
 */
export const isSameGraphStructure = (left: FlatGraphNode[], right: FlatGraphNode[]) => {
  if (left.length !== right.length) return false;
  const key = (node: FlatGraphNode) => {
    const settings = Object.keys(node.settings ?? {})
      .sort()
      .map((settingKey) => `${settingKey}=${node.settings?.[settingKey] ?? ''}`)
      .join(',');
    return [
      node._id,
      node.parentId ?? '',
      node.stage ?? '',
      node.technology ?? '',
      node.type,
      settings,
    ].join('|');
  };
  const rightKeys = new Map(right.map((node) => [node._id, key(node)] as const));
  return left.every((node) => rightKeys.get(node._id) === key(node));
};
