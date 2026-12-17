import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import React from 'react';

import {
  createUseStateStub,
  loadFreshModule,
  mountClassComponent,
  stubResolvedModule,
} from './testUtils';

type AnyElement = React.ReactElement<any>;

const technologies = [
  { _id: 't-normalize', name: 'Normalize', stage: 'PREPROCESSING', settings: [] },
  { _id: 't-pca', name: 'PCA', stage: 'FEATURE_EXTRACTION', settings: [] },
  { _id: 't-svm', name: 'SVM', stage: 'CLASSIFICATION', settings: [] },
];

const savedGraphNodes = [
  {
    _id: 'normalize',
    label: 'Normalize',
    technology: 'Normalize',
    stage: 'PREPROCESSING',
    type: 'technology',
    parentId: null,
    settings: [],
  },
  {
    _id: 'svm',
    label: 'SVM',
    technology: 'SVM',
    stage: 'CLASSIFICATION',
    type: 'technology',
    parentId: 'normalize',
    settings: [],
  },
];

/**
 * Renders the constructor with React's hooks replaced by plain stores, so a test can call the
 * handlers the page hands to its elements and render again to see the new state.
 */
const setupConstructor = (t: TestContext) => {
  const compiledFile = path.resolve(
    __dirname,
    '../src/components/experiments/ExperimentGraphConstructor/ExperimentGraphConstructor.js'
  );
  const state = createUseStateStub();
  const refs: Array<{ current: unknown }> = [];
  let refCursor = 0;

  stubResolvedModule(t, compiledFile, 'react', {
    ...React,
    useState: state.useState,
    useRef: <T,>(initial: T) => {
      const index = refCursor;
      refCursor += 1;
      if (!refs[index]) refs[index] = { current: initial };
      return refs[index] as { current: T };
    },
    useMemo: <T,>(factory: () => T) => factory(),
    useSyncExternalStore: <T,>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
    useEffect: (effect: () => void | (() => void)) => {
      const cleanup = effect();
      if (typeof cleanup === 'function') cleanup();
    },
  });
  stubResolvedModule(t, compiledFile, 'react-router-dom', {
    Link: function Link(props: any) {
      return React.createElement('a', props, props.children);
    },
    useLocation: () => ({ state: null }),
  });
  stubResolvedModule(t, compiledFile, 'reactflow', {
    __esModule: true,
    Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
    Handle: function Handle() {
      return null;
    },
    default: function ReactFlow(props: any) {
      return React.createElement('react-flow', props);
    },
  });
  stubResolvedModule(t, compiledFile, '../../ui/Modal', {
    Modal: function Modal(props: any) {
      return React.createElement('modal', props, props.open ? props.children : null);
    },
  });
  stubResolvedModule(t, compiledFile, '../GraphSettingsModal', {
    GraphSettingsModal: function GraphSettingsModal(props: any) {
      return React.createElement('graph-settings-modal', props);
    },
  });

  const updateCalls: any[] = [];
  const server = { nodes: savedGraphNodes as any[], reject: null as string | null };
  const experiment = {
    _id: 'exp-1',
    status: 'configuring',
    graph: { nodes: server.nodes, settings: null },
  };
  const realGraphql = loadFreshModule<Record<string, unknown>>(
    path.resolve(__dirname, '../src/components/experiments/ExperimentGraphConstructor/graphql')
  );
  stubResolvedModule(t, compiledFile, './graphql', {
    ...realGraphql,
    useExperimentQuery: () => ({ data: { experiment }, loading: false, error: undefined }),
    useTechnologiesQuery: () => ({ data: { technologies }, loading: false, error: undefined }),
    useUpdateExperimentMutation: () => [
      async (options: any) => {
        updateCalls.push(options);
        if (server.reject) throw new Error(server.reject);
        server.nodes = options.variables.input.graphNodes;
        experiment.graph = { nodes: server.nodes, settings: null };
        return { data: { updateExperiment: { graph: { nodes: server.nodes } } } };
      },
      { loading: false, error: undefined },
    ],
    useGenerateExperimentGraphMutation: () => [async () => ({}), { loading: false }],
  });

  const module = loadFreshModule<
    typeof import('../src/components/experiments/ExperimentGraphConstructor/ExperimentGraphConstructor')
  >(
    path.resolve(
      __dirname,
      '../src/components/experiments/ExperimentGraphConstructor/ExperimentGraphConstructor'
    )
  );
  const Component = module.default as unknown as (props: { experimentId: string }) => AnyElement;
  let editor: ReturnType<typeof mountClassComponent<any, any>> | null = null;

  // A render goes down the page as React would: the wrapper gives the GraphDraftEditor element,
  // the class instance (created once, then updated with the new props) renders the view, and
  // the view function gives the tree. The effects run during the render and their state updates
  // show in the next one, as React would render again after them: render twice and hand back
  // the second tree.
  const renderOnce = () => {
    state.reset();
    refCursor = 0;
    const wrapper = Component({ experimentId: 'exp-1' });
    if (!editor) {
      editor = mountClassComponent(wrapper.type as any, wrapper.props);
    } else {
      editor.update(wrapper.props);
    }
    const view = editor.instance.render() as AnyElement;
    return (view.type as (props: unknown) => AnyElement)(view.props);
  };
  const render = () => {
    renderOnce();
    return renderOnce();
  };

  // Like findElements, but it does not look inside a closed modal: the stubbed Modal is never
  // rendered, so its children are still in the tree.
  const findVisible = (
    node: unknown,
    predicate: (element: AnyElement) => boolean,
    results: AnyElement[] = []
  ): AnyElement[] => {
    if (Array.isArray(node)) {
      node.forEach((child) => findVisible(child, predicate, results));
      return results;
    }
    if (!React.isValidElement(node)) return results;
    const element = node as AnyElement;
    if (element.props?.open === false) return results;
    if (predicate(element)) results.push(element);
    findVisible(element.props?.children, predicate, results);
    return results;
  };
  const findOne = (node: unknown, predicate: (element: AnyElement) => boolean) =>
    findVisible(node, predicate)[0] ?? null;

  const text = (node: unknown): string => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(text).join('');
    if (React.isValidElement(node)) return text((node as AnyElement).props.children);
    return '';
  };

  const flowNodes = (tree: AnyElement) =>
    (
      findOne(
        tree,
        (element) => (element.props as { className?: string })?.className === 'constructor-flow'
      ) as AnyElement
    ).props.nodes as Array<{
      id: string;
      data: { onAdd: (id: string) => void; onDelete: (id: string) => void };
    }>;
  const flowNode = (tree: AnyElement, id: string) => {
    const found = flowNodes(tree).find((item) => item.id === id);
    assert.ok(found, `flow node ${id}`);
    return found;
  };
  const button = (tree: AnyElement, label: string) => {
    const found = findVisible(tree, (element) => element.type === 'button').find(
      (element) => text(element) === label
    ) as AnyElement | undefined;
    assert.ok(found, `button ${label}`);
    return found;
  };
  const graphIds = (tree: AnyElement) =>
    flowNodes(tree)
      .map((item) => item.id)
      .filter((id) => id !== 'graph-root')
      .sort();
  const alerts = (tree: AnyElement) =>
    findVisible(
      tree,
      (element) => typeof element.type === 'function' && 'variant' in (element.props as object)
    ).map((element) => `${(element as AnyElement).props.variant}: ${text(element)}`);

  /** Opens the add dialog under parentId, picks the stage and submits it. */
  const addNode = (parentId: string, stage: string) => {
    flowNode(render(), parentId).data.onAdd(parentId);
    let tree = render();
    const stageSelect = findOne(
      tree,
      (element) => element.props?.id === 'node-stage'
    ) as AnyElement;
    if (stageSelect.props.value !== stage) {
      stageSelect.props.onChange({ target: { value: stage } });
      tree = render();
    }
    const form = findOne(tree, (element) => element.type === 'form') as AnyElement;
    form.props.onSubmit({ preventDefault: () => undefined });
    return render();
  };

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  return {
    render,
    flush,
    addNode,
    findOne,
    flowNode,
    button,
    graphIds,
    alerts,
    text,
    updateCalls,
    server,
  };
};

test('the constructor changes only the draft and writes it after "Save graph" and both checks', async (t) => {
  const page = setupConstructor(t);
  // Loaded after the stubs: the i18n module reads React's hooks when it is loaded.
  const { getMessages } = loadFreshModule<typeof import('../src/i18n')>(
    path.resolve(__dirname, '../src/i18n')
  );
  const m = getMessages('uk').graph.constructor;

  let tree = page.render();
  assert.deepEqual(page.graphIds(tree), ['normalize', 'svm']);
  assert.equal(page.button(tree, m.saveGraph).props.disabled, true, 'nothing to save yet');

  // Add: feature extraction under the root. Only the draft changes.
  tree = page.addNode('normalize', 'FEATURE_EXTRACTION');
  const pcaId = page.graphIds(tree).find((id) => id !== 'normalize' && id !== 'svm');
  assert.ok(pcaId);
  assert.equal(page.updateCalls.length, 0);
  assert.equal(page.button(tree, m.saveGraph).props.disabled, false);
  assert.ok(page.text(tree).includes(m.unsavedChanges));
  assert.deepEqual(page.alerts(tree), [`info: ${m.nodeAdded}`]);

  // Save is refused: the new leaf is not a classification node. Nothing is written.
  page.button(tree, m.saveGraph).props.onClick();
  await page.flush();
  tree = page.render();
  assert.equal(page.updateCalls.length, 0);
  assert.equal(page.alerts(tree).length, 1);
  assert.match(page.alerts(tree)[0], /^error: /);
  assert.ok(page.alerts(tree)[0].includes(m.saveRejected));
  assert.ok(page.alerts(tree)[0].includes('PCA'));
  assert.equal(page.graphIds(tree).length, 3, 'the draft stays for correction');

  // Add is refused under a classification node: the reason is shown, the draft is unchanged.
  page.flowNode(tree, 'svm').data.onAdd('svm');
  tree = page.render();
  const form = page.findOne(tree, (element) => element.type === 'form') as AnyElement;
  form.props.onSubmit({ preventDefault: () => undefined });
  tree = page.render();
  assert.ok(
    page.alerts(tree).some((alert) => alert === `error: ${m.draftErrors.parentIsClassification}`)
  );
  assert.equal(page.graphIds(tree).length, 3);
  page.button(tree, m.cancel).props.onClick();

  // Complete the branch and save: both checks pass and the graph is written once.
  tree = page.addNode(pcaId, 'CLASSIFICATION');
  assert.equal(page.updateCalls.length, 0);
  page.button(tree, m.saveGraph).props.onClick();
  await page.flush();
  tree = page.render();
  assert.equal(page.updateCalls.length, 1);
  const written = page.updateCalls[0].variables.input.graphNodes;
  assert.equal(written.length, 4);
  assert.ok(written.some((item: any) => item._id === pcaId && item.parentId === 'normalize'));
  assert.deepEqual(page.alerts(tree), [`success: ${m.graphSaved}`]);
  assert.equal(page.button(tree, m.saveGraph).props.disabled, true, 'saved: nothing left to save');

  // Delete the feature-extraction branch: the node and its child leave the draft only.
  page.flowNode(tree, pcaId).data.onDelete(pcaId);
  tree = page.render();
  page.button(tree, m.delete).props.onClick();
  tree = page.render();
  assert.deepEqual(page.graphIds(tree), ['normalize', 'svm']);
  assert.equal(page.updateCalls.length, 1);
  assert.deepEqual(page.alerts(tree), [`info: ${m.nodesRemoved(2)}`]);

  // The backend refuses the save: the saved version stays and so does the draft.
  page.server.reject = 'Сервер відхилив граф';
  page.button(tree, m.saveGraph).props.onClick();
  await page.flush();
  tree = page.render();
  assert.equal(page.updateCalls.length, 2);
  assert.equal(page.server.nodes.length, 4);
  assert.deepEqual(page.graphIds(tree), ['normalize', 'svm']);
  assert.deepEqual(page.alerts(tree), [`error: ${m.saveRejected}: Сервер відхилив граф`]);

  // Discard returns the draft to the saved version.
  page.button(tree, m.discardChanges).props.onClick();
  tree = page.render();
  assert.equal(page.graphIds(tree).length, 4);
  assert.equal(page.button(tree, m.saveGraph).props.disabled, true);
});

test('the constructor deletes a branch only after confirmation and refuses one that would leave the parent unfinished', (t) => {
  const page = setupConstructor(t);
  const { getMessages } = loadFreshModule<typeof import('../src/i18n')>(
    path.resolve(__dirname, '../src/i18n')
  );
  const m = getMessages('uk').graph.constructor;

  // svm is the only child of normalize: the confirmed delete is refused with the reason.
  let tree = page.render();
  page.flowNode(tree, 'svm').data.onDelete('svm');
  tree = page.render();
  assert.deepEqual(page.graphIds(tree), ['normalize', 'svm'], 'opening the dialog deletes nothing');
  page.button(tree, m.delete).props.onClick();
  tree = page.render();
  assert.deepEqual(page.graphIds(tree), ['normalize', 'svm']);
  assert.ok(
    page
      .alerts(tree)
      .includes(`error: ${m.draftErrors.parentBecomesUnclassifiedLeaf('Normalize')}`),
    'the dialog stays open with the reason'
  );
  assert.equal(page.button(tree, m.saveGraph).props.disabled, true, 'the draft is unchanged');
  page.button(tree, m.cancel).props.onClick();

  // Deleting the branch from the shared input removes the node with every descendant.
  tree = page.render();
  page.flowNode(tree, 'normalize').data.onDelete('normalize');
  tree = page.render();
  page.button(tree, m.delete).props.onClick();
  tree = page.render();
  assert.deepEqual(page.graphIds(tree), []);
  assert.deepEqual(page.alerts(tree), [`info: ${m.nodesRemoved(2)}`]);
  assert.equal(page.updateCalls.length, 0, 'deleting does not write the graph');
});
