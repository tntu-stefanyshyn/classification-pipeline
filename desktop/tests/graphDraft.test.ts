import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ClassificationStage } from '../src/graphql/types.generated';
import {
  addDraftNode,
  isSameGraphStructure,
  removeDraftNode,
  updateDraftNode,
  validateGraphForSave,
  validateGraphRules,
  validateLeafClassification,
} from '../src/components/experiments/ExperimentGraphConstructor/utils/draft';
import type { FlatGraphNode } from '../src/components/experiments/ExperimentGraphConstructor/ExperimentGraphConstructor.types';

const node = (
  _id: string,
  stage: ClassificationStage,
  parentId: string | null = null,
  settings: Record<string, string> = {}
): FlatGraphNode => ({
  _id,
  label: _id,
  technology: _id,
  stage,
  type: 'technology',
  parentId,
  settings,
});

// normalize → { pca → svm, knn }
const baseGraph = (): FlatGraphNode[] => [
  node('normalize', ClassificationStage.PREPROCESSING),
  node('pca', ClassificationStage.FEATURE_EXTRACTION, 'normalize'),
  node('svm', ClassificationStage.CLASSIFICATION, 'pca'),
  node('knn', ClassificationStage.CLASSIFICATION, 'normalize'),
];

const withoutParent = (value: FlatGraphNode): Omit<FlatGraphNode, 'parentId'> => {
  const rest: Partial<FlatGraphNode> = { ...value };
  delete rest.parentId;
  return rest as Omit<FlatGraphNode, 'parentId'>;
};

test('addDraftNode adds a node under its parent and leaves the given draft unchanged', () => {
  const draft = baseGraph();
  const snapshot = structuredClone(draft);
  const result = addDraftNode(draft, {
    parentId: 'pca',
    node: withoutParent(node('lda', ClassificationStage.DIMENSIONALITY_REDUCTION)),
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.nodes.length, 5);
  assert.deepEqual(
    result.nodes.at(-1),
    node('lda', ClassificationStage.DIMENSIONALITY_REDUCTION, 'pca')
  );
  assert.deepEqual(draft, snapshot);
});

test('addDraftNode adds a root node and accepts the parent stage itself', () => {
  const root = addDraftNode(baseGraph(), {
    parentId: null,
    node: withoutParent(node('scale', ClassificationStage.PREPROCESSING)),
  });
  assert.equal(root.ok, true);

  const sameStage = addDraftNode(baseGraph(), {
    parentId: 'normalize',
    node: withoutParent(node('filter', ClassificationStage.PREPROCESSING)),
  });
  assert.equal(sameStage.ok, true);
});

test('addDraftNode refuses an inadmissible node and gives the reason', () => {
  const draft = baseGraph();
  const snapshot = structuredClone(draft);
  const cases: Array<[Parameters<typeof addDraftNode>[1], string]> = [
    [
      { parentId: 'missing', node: withoutParent(node('x', ClassificationStage.CLASSIFICATION)) },
      'parentNotFound',
    ],
    [
      { parentId: 'svm', node: withoutParent(node('x', ClassificationStage.CLASSIFICATION)) },
      'parentIsClassification',
    ],
    [
      { parentId: 'pca', node: withoutParent(node('x', ClassificationStage.PREPROCESSING)) },
      'stageBeforeParent',
    ],
    [
      { parentId: 'pca', node: withoutParent(node('svm', ClassificationStage.CLASSIFICATION)) },
      'duplicateId',
    ],
    [
      {
        parentId: 'pca',
        node: { ...withoutParent(node('x', ClassificationStage.CLASSIFICATION)), technology: ' ' },
      },
      'technologyRequired',
    ],
    [
      {
        parentId: 'pca',
        node: withoutParent(node('x', ClassificationStage.CLASSIFICATION, null, { C: ' ' })),
        requiredSettings: [{ key: 'C', label: 'Regularization' }],
      },
      'requiredSettingMissing',
    ],
  ];

  cases.forEach(([input, code]) => {
    const result = addDraftNode(draft, input);
    assert.equal(result.ok, false, code);
    if (result.ok) return;
    assert.equal(result.error.code, code);
    assert.ok(result.error.message.length > 0);
  });
  assert.deepEqual(draft, snapshot);
});

test('draft operations are refused while the experiment is locked', () => {
  const draft = baseGraph();
  const added = addDraftNode(
    draft,
    { parentId: 'pca', node: withoutParent(node('x', ClassificationStage.CLASSIFICATION)) },
    { locked: true }
  );
  const removed = removeDraftNode(draft, 'pca', { locked: true });
  const updated = updateDraftNode(
    draft,
    { nodeId: 'svm', changes: { stage: ClassificationStage.CLASSIFICATION, technology: 'knn' } },
    { locked: true }
  );

  [added, removed, updated].forEach((result) => {
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'experimentLocked');
  });
});

test('removeDraftNode removes the node with its whole branch and selects the parent', () => {
  const draft = baseGraph();
  const snapshot = structuredClone(draft);
  const result = removeDraftNode(draft, 'pca');

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.nodes.map((item) => item._id),
    ['normalize', 'knn']
  );
  assert.deepEqual(result.removedIds, ['pca', 'svm']);
  assert.equal(result.nextActiveId, 'normalize');
  assert.deepEqual(draft, snapshot);

  const root = removeDraftNode(draft, 'normalize');
  assert.equal(root.ok, true);
  if (root.ok) {
    assert.deepEqual(root.nodes, []);
    assert.equal(root.nextActiveId, null);
  }
});

test('removeDraftNode removes a whole multi-level branch and keeps the other branches', () => {
  // normalize → { ica → pca → { lda → svm, rf }, knn }, and a second root branch csp → lr
  const draft = [
    node('normalize', ClassificationStage.PREPROCESSING),
    node('ica', ClassificationStage.PREPROCESSING, 'normalize'),
    node('pca', ClassificationStage.FEATURE_EXTRACTION, 'ica'),
    node('lda', ClassificationStage.DIMENSIONALITY_REDUCTION, 'pca'),
    node('svm', ClassificationStage.CLASSIFICATION, 'lda'),
    node('rf', ClassificationStage.CLASSIFICATION, 'pca'),
    node('knn', ClassificationStage.CLASSIFICATION, 'normalize'),
    node('csp', ClassificationStage.FEATURE_EXTRACTION),
    node('lr', ClassificationStage.CLASSIFICATION, 'csp'),
  ];
  const snapshot = structuredClone(draft);

  const result = removeDraftNode(draft, 'ica');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual([...result.removedIds].sort(), ['ica', 'lda', 'pca', 'rf', 'svm']);
  assert.deepEqual(
    result.nodes.map((item) => item._id),
    ['normalize', 'knn', 'csp', 'lr']
  );
  assert.equal(result.nextActiveId, 'normalize');
  assert.deepEqual(draft, snapshot, 'the given draft is not changed');
  assert.equal(validateGraphForSave(result.nodes).ok, true, 'every remaining branch is complete');

  // A branch that starts at the shared EEG input has no parent node to check.
  const rootBranch = removeDraftNode(draft, 'csp');
  assert.equal(rootBranch.ok, true);
  if (rootBranch.ok) {
    assert.deepEqual([...rootBranch.removedIds].sort(), ['csp', 'lr']);
    assert.equal(rootBranch.nodes.length, 7);
    assert.equal(rootBranch.nextActiveId, null);
  }
});

test('removeDraftNode refuses a removal that would leave the parent a leaf without classification', () => {
  // normalize → pca → svm, and normalize → knn
  const draft = [
    node('normalize', ClassificationStage.PREPROCESSING),
    node('pca', ClassificationStage.FEATURE_EXTRACTION, 'normalize'),
    node('svm', ClassificationStage.CLASSIFICATION, 'pca'),
    node('knn', ClassificationStage.CLASSIFICATION, 'normalize'),
  ];
  const snapshot = structuredClone(draft);

  // svm is the only child of pca: pca would become a leaf without classification.
  const result = removeDraftNode(draft, 'svm', { locale: 'uk' });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, 'parentBecomesUnclassifiedLeaf');
    assert.deepEqual(result.error.nodeIds, ['pca']);
    assert.ok(result.error.message.includes('pca'), 'the message names the parent');
    assert.ok(result.error.message.includes('класифікації'));
  }
  assert.deepEqual(draft, snapshot, 'the draft is unchanged');

  // With a sibling left the parent keeps a child, so the removal is allowed.
  const sibling = removeDraftNode(draft, 'knn');
  assert.equal(sibling.ok, true);
  if (sibling.ok) assert.deepEqual(sibling.removedIds, ['knn']);
});

test('removeDraftNode refuses a node that is not in the draft', () => {
  const draft = baseGraph();
  const result = removeDraftNode(draft, 'missing');
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, 'nodeNotFound');
    assert.deepEqual(result.error.nodeIds, ['missing']);
  }
});

test('updateDraftNode keeps the stage between the parent and the children', () => {
  const draft = baseGraph();

  const ok = updateDraftNode(draft, {
    nodeId: 'pca',
    changes: {
      stage: ClassificationStage.DIMENSIONALITY_REDUCTION,
      technology: 'lda',
      label: 'LDA',
    },
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.nodes[1].stage, ClassificationStage.DIMENSIONALITY_REDUCTION);
    assert.equal(ok.nodes[1].label, 'LDA');
    assert.equal(draft[1].stage, ClassificationStage.FEATURE_EXTRACTION);
  }

  const toClassification = updateDraftNode(draft, {
    nodeId: 'pca',
    changes: { stage: ClassificationStage.CLASSIFICATION, technology: 'svm' },
  });
  assert.equal(toClassification.ok, false);
  if (!toClassification.ok) {
    assert.equal(toClassification.error.code, 'classificationWithChildren');
  }

  const graphWithReduction = [
    node('normalize', ClassificationStage.PREPROCESSING),
    node('pca', ClassificationStage.FEATURE_EXTRACTION, 'normalize'),
    node('svm', ClassificationStage.CLASSIFICATION, 'pca'),
  ];
  const afterChildren = updateDraftNode(graphWithReduction, {
    nodeId: 'normalize',
    changes: { stage: ClassificationStage.DIMENSIONALITY_REDUCTION, technology: 'lda' },
  });
  assert.equal(afterChildren.ok, false);
  if (!afterChildren.ok) assert.equal(afterChildren.error.code, 'stageAfterChildren');

  const beforeParent = updateDraftNode(draft, {
    nodeId: 'svm',
    changes: { stage: ClassificationStage.PREPROCESSING, technology: 'normalize' },
  });
  assert.equal(beforeParent.ok, false);
  if (!beforeParent.ok) assert.equal(beforeParent.error.code, 'stageBeforeParent');

  const missing = updateDraftNode(draft, {
    nodeId: 'missing',
    changes: { stage: ClassificationStage.CLASSIFICATION, technology: 'svm' },
  });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error.code, 'nodeNotFound');
});

test('validateLeafClassification passes when every leaf is a classification node', () => {
  assert.deepEqual(validateLeafClassification(baseGraph()), { ok: true });
  assert.deepEqual(validateLeafClassification([]), { ok: true });
});

test('validateLeafClassification names every leaf without classification', () => {
  const draft = [...baseGraph(), node('lda', ClassificationStage.DIMENSIONALITY_REDUCTION, 'pca')];
  const lonelyRoot = node('scale', ClassificationStage.PREPROCESSING);
  const result = validateLeafClassification([...draft, lonelyRoot], 'en');

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'leafWithoutClassification');
  assert.deepEqual(result.error.nodeIds, ['lda', 'scale']);
  assert.equal(
    result.error.message,
    'Every leaf node must be a classification node. Without classification: lda, scale.'
  );
});

test('validateGraphRules reports the construction rules the backend checks', () => {
  const cases: Array<[FlatGraphNode[], string]> = [
    [
      [
        node('a', ClassificationStage.CLASSIFICATION),
        node('a', ClassificationStage.CLASSIFICATION),
      ],
      'duplicateId',
    ],
    [[node('a', ClassificationStage.CLASSIFICATION, 'a')], 'selfParent'],
    [[node('a', ClassificationStage.CLASSIFICATION, 'missing')], 'parentNotFound'],
    [
      [
        node('svm', ClassificationStage.CLASSIFICATION),
        node('knn', ClassificationStage.CLASSIFICATION, 'svm'),
      ],
      'parentIsClassification',
    ],
    [
      [
        node('pca', ClassificationStage.FEATURE_EXTRACTION),
        node('normalize', ClassificationStage.PREPROCESSING, 'pca'),
      ],
      'stageBeforeParent',
    ],
    [
      [
        node('a', ClassificationStage.PREPROCESSING, 'c'),
        node('b', ClassificationStage.PREPROCESSING, 'a'),
        node('c', ClassificationStage.PREPROCESSING, 'b'),
      ],
      'cycle',
    ],
  ];

  cases.forEach(([nodes, code]) => {
    const result = validateGraphRules(nodes, 'en');
    assert.equal(result.ok, false, code);
    if (!result.ok) assert.equal(result.error.code, code);
  });

  const cycle = validateGraphRules(cases[5][0], 'en');
  if (!cycle.ok)
    assert.equal(cycle.error.message, 'The graph cannot contain cycles: a → b → c → a.');
  assert.deepEqual(validateGraphRules(baseGraph()), { ok: true });
});

test('validateGraphForSave checks the leaves first, then the construction rules', () => {
  assert.deepEqual(validateGraphForSave(baseGraph()), { ok: true });
  assert.deepEqual(validateGraphForSave([]), { ok: true });

  // Breaks both checks: the leaf check is reported.
  const both = validateGraphForSave([
    node('pca', ClassificationStage.FEATURE_EXTRACTION),
    node('normalize', ClassificationStage.PREPROCESSING, 'pca'),
  ]);
  assert.equal(both.ok, false);
  if (!both.ok) assert.equal(both.error.code, 'leafWithoutClassification');

  // Passes the leaf check, fails the rules.
  const rules = validateGraphForSave([
    node('pca', ClassificationStage.FEATURE_EXTRACTION),
    node('normalize', ClassificationStage.PREPROCESSING, 'pca'),
    node('svm', ClassificationStage.CLASSIFICATION, 'normalize'),
  ]);
  assert.equal(rules.ok, false);
  if (!rules.ok) assert.equal(rules.error.code, 'stageBeforeParent');
});

test('isSameGraphStructure ignores labels and order but not saved fields', () => {
  const saved = baseGraph();
  const relabeled = saved.map((item) => ({ ...item, label: `${item.label} (display)` })).reverse();
  assert.equal(isSameGraphStructure(relabeled, saved), true);

  const changedSetting = saved.map((item) =>
    item._id === 'svm' ? { ...item, settings: { C: '2' } } : item
  );
  assert.equal(isSameGraphStructure(changedSetting, saved), false);
  assert.equal(isSameGraphStructure(saved.slice(1), saved), false);
  assert.equal(
    isSameGraphStructure(
      saved.map((item) => (item._id === 'knn' ? { ...item, parentId: 'pca' } : item)),
      saved
    ),
    false
  );
});

test('addDraftNode allows two compatible nodes of the same stage one after the other', () => {
  const first = addDraftNode(baseGraph(), {
    parentId: 'normalize',
    node: withoutParent(node('filter', ClassificationStage.PREPROCESSING)),
    technologyStage: ClassificationStage.PREPROCESSING,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;

  const second = addDraftNode(first.nodes, {
    parentId: 'filter',
    node: withoutParent(node('scale', ClassificationStage.PREPROCESSING)),
    technologyStage: ClassificationStage.PREPROCESSING,
  });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.deepEqual(
    second.nodes.slice(-2).map((item) => [item._id, item.parentId, item.stage]),
    [
      ['filter', 'normalize', ClassificationStage.PREPROCESSING],
      ['scale', 'filter', ClassificationStage.PREPROCESSING],
    ]
  );
});

test('addDraftNode refuses a move to an earlier stage and keeps the draft', () => {
  const draft = baseGraph();
  const snapshot = structuredClone(draft);
  const result = addDraftNode(
    draft,
    {
      parentId: 'pca',
      node: withoutParent(node('scale', ClassificationStage.PREPROCESSING)),
      technologyStage: ClassificationStage.PREPROCESSING,
    },
    { locale: 'en' }
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'stageBeforeParent');
  assert.deepEqual(result.error.nodeIds, ['pca']);
  assert.deepEqual(draft, snapshot);
});

test('addDraftNode and updateDraftNode refuse a technology of another stage', () => {
  const draft = baseGraph();
  const snapshot = structuredClone(draft);

  const added = addDraftNode(
    draft,
    {
      parentId: 'pca',
      node: withoutParent(node('lda', ClassificationStage.CLASSIFICATION)),
      technologyStage: ClassificationStage.DIMENSIONALITY_REDUCTION,
    },
    { locale: 'en' }
  );
  assert.equal(added.ok, false);
  if (added.ok) return;
  assert.equal(added.error.code, 'technologyStageMismatch');
  assert.ok(added.error.message.includes('lda'));

  const unknown = addDraftNode(draft, {
    parentId: 'pca',
    node: withoutParent(node('mystery', ClassificationStage.CLASSIFICATION)),
    technologyStage: null,
  });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.equal(unknown.error.code, 'technologyStageMismatch');

  const updated = updateDraftNode(draft, {
    nodeId: 'svm',
    changes: { stage: ClassificationStage.CLASSIFICATION, technology: 'pca', settings: {} },
    technologyStage: ClassificationStage.FEATURE_EXTRACTION,
  });
  assert.equal(updated.ok, false);
  if (updated.ok) return;
  assert.equal(updated.error.code, 'technologyStageMismatch');
  assert.deepEqual(draft, snapshot);
});

test('validateGraphForSave refuses a graph with an unfinished branch', () => {
  // normalize → { pca (no classification after it), knn }
  const unfinished = [
    node('normalize', ClassificationStage.PREPROCESSING),
    node('pca', ClassificationStage.FEATURE_EXTRACTION, 'normalize'),
    node('knn', ClassificationStage.CLASSIFICATION, 'normalize'),
  ];
  const result = validateGraphForSave(unfinished, 'en');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'leafWithoutClassification');
  assert.deepEqual(result.error.nodeIds, ['pca']);
});
