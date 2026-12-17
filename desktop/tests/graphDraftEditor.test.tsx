import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ClassificationStage } from '../src/graphql/types.generated';
import { getMessages } from '../src/i18n';
import GraphDraftEditor from '../src/components/experiments/ExperimentGraphConstructor/components/GraphDraftEditor/GraphDraftEditor';
import type {
  GraphDraftApi,
  GraphDraftEditorProps,
} from '../src/components/experiments/ExperimentGraphConstructor/components/GraphDraftEditor/GraphDraftEditor.types';
import type { FlatGraphNode } from '../src/components/experiments/ExperimentGraphConstructor/ExperimentGraphConstructor.types';
import { mountClassComponent } from './testUtils';

const messages = getMessages('en').graph.constructor;

const node = (
  _id: string,
  stage: ClassificationStage,
  parentId: string | null = null
): FlatGraphNode => ({
  _id,
  label: _id,
  technology: _id,
  stage,
  type: 'technology',
  parentId,
  settings: {},
});

const newNode = (_id: string, stage: ClassificationStage): Omit<FlatGraphNode, 'parentId'> => {
  const rest: Partial<FlatGraphNode> = node(_id, stage);
  delete rest.parentId;
  return rest as Omit<FlatGraphNode, 'parentId'>;
};

// normalize → svm
const savedGraph = () => [
  node('normalize', ClassificationStage.PREPROCESSING),
  node('svm', ClassificationStage.CLASSIFICATION, 'normalize'),
];

type Deferred = { resolve: (nodes: FlatGraphNode[]) => void; reject: (error: Error) => void };

const setup = (overrides: Partial<GraphDraftEditorProps> = {}) => {
  const persistCalls: FlatGraphNode[][] = [];
  const pending: Deferred[] = [];
  const props: GraphDraftEditorProps = {
    serverNodes: savedGraph(),
    locked: false,
    locale: 'en',
    messages,
    // Each write waits until the test settles it, so a test can act while a save is running.
    persist: (nodes) =>
      new Promise<FlatGraphNode[]>((resolve, reject) => {
        persistCalls.push(nodes);
        pending.push({ resolve, reject });
      }),
    children: (draft) => draft as never,
    ...overrides,
  };
  const editor = mountClassComponent(GraphDraftEditor, props);
  const draft = () => editor.instance.render() as unknown as GraphDraftApi;
  const ids = () => draft().nodes.map((item) => item._id);
  return { editor, props, draft, ids, persistCalls, pending };
};

test('GraphDraftEditor adds, edits and deletes nodes in the draft only', () => {
  const { draft, ids, persistCalls } = setup();

  const added = draft().addNode({
    parentId: 'normalize',
    node: newNode('pca', ClassificationStage.FEATURE_EXTRACTION),
  });
  assert.equal(added.ok, true);
  assert.deepEqual(ids(), ['normalize', 'svm', 'pca']);
  assert.equal(draft().hasUnsavedChanges, true);
  assert.deepEqual(draft().feedback, { variant: 'info', message: messages.nodeAdded });
  assert.deepEqual(
    draft().savedNodes.map((item) => item._id),
    ['normalize', 'svm']
  );

  const edited = draft().updateNode({
    nodeId: 'pca',
    changes: { stage: ClassificationStage.DIMENSIONALITY_REDUCTION, technology: 'lda' },
  });
  assert.equal(edited.ok, true);
  assert.equal(draft().nodes[2].stage, ClassificationStage.DIMENSIONALITY_REDUCTION);
  assert.deepEqual(draft().feedback, { variant: 'info', message: messages.nodeUpdated });

  const removed = draft().removeNode('normalize');
  assert.equal(removed.ok, true);
  if (removed.ok) assert.deepEqual(removed.removedIds, ['normalize', 'svm', 'pca']);
  assert.deepEqual(ids(), []);
  assert.deepEqual(draft().feedback, { variant: 'info', message: messages.nodesRemoved(3) });

  assert.equal(persistCalls.length, 0);
});

test('GraphDraftEditor refuses an inadmissible change, keeps the draft and gives the reason', () => {
  const { draft, ids } = setup();

  const underClassifier = draft().addNode({
    parentId: 'svm',
    node: newNode('knn', ClassificationStage.CLASSIFICATION),
  });
  assert.equal(underClassifier.ok, false);
  assert.equal(draft().draftError, messages.draftErrors.parentIsClassification);
  assert.deepEqual(ids(), ['normalize', 'svm']);
  assert.equal(draft().hasUnsavedChanges, false);

  const missing = draft().removeNode('missing');
  assert.equal(missing.ok, false);
  assert.equal(draft().draftError, messages.draftErrors.nodeNotFound);

  draft().clearDraftError();
  assert.equal(draft().draftError, null);
  assert.deepEqual(ids(), ['normalize', 'svm']);
});

test('GraphDraftEditor refuses a removal that would leave the parent without classification', () => {
  const { draft, ids, persistCalls } = setup();

  // svm is the only child of normalize.
  const refused = draft().removeNode('svm');
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.error.code, 'parentBecomesUnclassifiedLeaf');
  assert.equal(draft().draftError, messages.draftErrors.parentBecomesUnclassifiedLeaf('normalize'));
  assert.deepEqual(ids(), ['normalize', 'svm']);
  assert.equal(draft().hasUnsavedChanges, false);
  assert.equal(persistCalls.length, 0);

  // Removing the whole branch from the parent is allowed.
  const removed = draft().removeNode('normalize');
  assert.equal(removed.ok, true);
  assert.deepEqual(ids(), []);
  assert.equal(draft().draftError, null);
  assert.equal(persistCalls.length, 0);
});

test('GraphDraftEditor saves only after the leaf check and the construction rules pass', async () => {
  const { draft, persistCalls, pending } = setup();

  // A feature-extraction leaf: the first check fails, nothing is written.
  draft().addNode({
    parentId: 'normalize',
    node: newNode('pca', ClassificationStage.FEATURE_EXTRACTION),
  });
  assert.equal(await draft().save(), false);
  assert.equal(persistCalls.length, 0);
  assert.equal(draft().feedback?.variant, 'error');
  assert.ok(draft().feedback?.message.startsWith(`${messages.saveRejected}: `));
  assert.ok(draft().feedback?.message.includes('pca'));
  assert.equal(draft().nodes.length, 3, 'the draft stays for correction');

  // Complete the branch: both checks pass and the draft is written once.
  draft().addNode({ parentId: 'pca', node: newNode('knn', ClassificationStage.CLASSIFICATION) });
  const saving = draft().save();
  assert.equal(draft().saving, true);
  assert.equal(persistCalls.length, 1);
  assert.deepEqual(
    persistCalls[0].map((item) => item._id),
    ['normalize', 'svm', 'pca', 'knn']
  );
  pending[0].resolve(persistCalls[0]);
  assert.equal(await saving, true);

  assert.equal(draft().saving, false);
  assert.equal(draft().hasUnsavedChanges, false);
  assert.equal(draft().savedNodes.length, 4);
  assert.deepEqual(draft().feedback, { variant: 'success', message: messages.graphSaved });
});

test('GraphDraftEditor starts one save for a double click', async () => {
  const { draft, persistCalls, pending } = setup();
  draft().addNode({
    parentId: 'normalize',
    node: newNode('knn', ClassificationStage.CLASSIFICATION),
  });

  const first = draft().save();
  const second = draft().save();
  assert.equal(await second, false);
  assert.equal(persistCalls.length, 1);
  pending[0].resolve(persistCalls[0]);
  assert.equal(await first, true);
});

test('GraphDraftEditor keeps the saved version and the draft when the backend refuses', async () => {
  const { draft, persistCalls, pending } = setup();
  draft().addNode({
    parentId: 'normalize',
    node: newNode('knn', ClassificationStage.CLASSIFICATION),
  });

  const saving = draft().save();
  pending[0].reject(new Error('Rejected by the server'));
  assert.equal(await saving, false);

  assert.equal(persistCalls.length, 1);
  assert.deepEqual(draft().feedback, {
    variant: 'error',
    message: `${messages.saveRejected}: Rejected by the server`,
  });
  assert.deepEqual(
    draft().savedNodes.map((item) => item._id),
    ['normalize', 'svm']
  );
  assert.deepEqual(
    draft().nodes.map((item) => item._id),
    ['normalize', 'svm', 'knn']
  );
  assert.equal(draft().hasUnsavedChanges, true);
  assert.equal(draft().saving, false);
});

test('GraphDraftEditor keeps a change made while the save was running as unsaved', async () => {
  const { draft, pending, persistCalls } = setup();
  draft().addNode({
    parentId: 'normalize',
    node: newNode('knn', ClassificationStage.CLASSIFICATION),
  });

  const saving = draft().save();
  draft().addNode({ parentId: null, node: newNode('scale', ClassificationStage.PREPROCESSING) });
  pending[0].resolve(persistCalls[0]);
  await saving;

  assert.deepEqual(
    draft().savedNodes.map((item) => item._id),
    ['normalize', 'svm', 'knn']
  );
  assert.deepEqual(
    draft().nodes.map((item) => item._id),
    ['normalize', 'svm', 'knn', 'scale']
  );
  assert.equal(draft().hasUnsavedChanges, true);
});

test('GraphDraftEditor follows the server, but never over unsaved changes', () => {
  const { editor, props, draft } = setup();
  const serverWithKnn = [
    ...savedGraph(),
    node('knn', ClassificationStage.CLASSIFICATION, 'normalize'),
  ];

  // Clean draft: it follows the new saved version.
  editor.update({ ...props, serverNodes: serverWithKnn });
  assert.equal(draft().nodes.length, 3);
  assert.equal(draft().hasUnsavedChanges, false);

  // The same graph in a new array (a refetch) changes nothing.
  const before = draft().nodes;
  editor.update({ ...props, serverNodes: serverWithKnn.map((item) => ({ ...item })) });
  assert.equal(draft().nodes, before);

  // Unsaved changes: the saved version follows the server, the draft stays.
  draft().removeNode('knn');
  editor.update({ ...props, serverNodes: savedGraph().slice(0, 1) });
  assert.deepEqual(
    draft().savedNodes.map((item) => item._id),
    ['normalize']
  );
  assert.deepEqual(
    draft().nodes.map((item) => item._id),
    ['normalize', 'svm']
  );

  // Discard returns to the saved version.
  draft().discardChanges();
  assert.deepEqual(
    draft().nodes.map((item) => item._id),
    ['normalize']
  );
  assert.deepEqual(draft().feedback, { variant: 'info', message: messages.changesDiscarded });
});

test('GraphDraftEditor refuses every change and every save while the experiment is locked', async () => {
  const { draft, persistCalls } = setup({ locked: true });

  const added = draft().addNode({
    parentId: 'normalize',
    node: newNode('knn', ClassificationStage.CLASSIFICATION),
  });
  assert.equal(added.ok, false);
  assert.equal(draft().draftError, messages.draftErrors.experimentLocked);

  draft().resetDraft();
  assert.equal(draft().nodes.length, 2);
  assert.equal(await draft().save(), false);
  assert.equal(persistCalls.length, 0);
});

test('GraphDraftEditor resets the draft and takes a graph saved by auto-fill', () => {
  const { draft, persistCalls } = setup();

  draft().resetDraft();
  assert.deepEqual(draft().nodes, []);
  assert.equal(draft().hasUnsavedChanges, true);
  assert.deepEqual(draft().feedback, { variant: 'info', message: messages.graphCleared });

  const generated = [node('svm', ClassificationStage.CLASSIFICATION)];
  draft().acceptSavedGraph(generated, { variant: 'success', message: messages.graphSaved });
  assert.equal(draft().nodes, generated);
  assert.equal(draft().savedNodes, generated);
  assert.equal(draft().hasUnsavedChanges, false);
  assert.equal(persistCalls.length, 0);
});

test('GraphDraftEditor does not touch its state after it is unmounted', async () => {
  const { editor, draft, persistCalls, pending } = setup();
  draft().addNode({
    parentId: 'normalize',
    node: newNode('knn', ClassificationStage.CLASSIFICATION),
  });

  const saving = draft().save();
  editor.unmount();
  pending[0].resolve(persistCalls[0]);
  assert.equal(await saving, true);
  assert.equal(draft().saving, true, 'no update after the unmount');
  assert.deepEqual(draft().feedback, { variant: 'info', message: messages.nodeAdded });
});

test('GraphDraftEditor does not write a graph with an unfinished branch', async () => {
  const { draft, ids, persistCalls } = setup();

  // Adding a node does not run the save checks: the unfinished branch stays in the draft.
  const added = draft().addNode({
    parentId: 'normalize',
    node: newNode('pca', ClassificationStage.FEATURE_EXTRACTION),
  });
  assert.equal(added.ok, true);
  assert.equal(draft().draftError, null);
  assert.equal(persistCalls.length, 0);

  assert.equal(await draft().save(), false);
  assert.equal(persistCalls.length, 0);
  assert.equal(draft().feedback?.variant, 'error');
  assert.ok(draft().feedback?.message.includes('pca'));
  assert.deepEqual(ids(), ['normalize', 'svm', 'pca']);
  assert.deepEqual(
    draft().savedNodes.map((item) => item._id),
    ['normalize', 'svm']
  );
  assert.equal(draft().hasUnsavedChanges, true);

  // Deleting the unfinished branch does not write either; it only changes the draft.
  const removed = draft().removeNode('pca');
  assert.equal(removed.ok, true);
  assert.equal(persistCalls.length, 0);
  assert.equal(draft().hasUnsavedChanges, false);
});
