import { useEffect, useMemo, useRef, useState, type FC } from 'react';
import { Link, useLocation } from 'react-router-dom';
import ReactFlow, { type Node, type NodeDragHandler, type ReactFlowInstance } from 'reactflow';
import { Modal } from '../../ui/Modal';
import { Alert } from '../../ui/Alert';
import { CheckboxField } from '../../inputs/CheckboxField';
import { InputControl } from '../../inputs/InputControl';
import { GraphSettingsModal } from '../GraphSettingsModal';
import { GraphNode } from './components/GraphNode';
import { useI18n } from '../../../i18n';
import { getLocalizedTechnologyLabel } from '../../../utils/technologyLabel';
import { classificationStages, getStageLabels } from './constants/stages';
import { DEFAULT_NODE_TYPE, DEFAULT_STAGE } from './constants/graph';
import {
  ClassificationStage,
  ExperimentStatus,
  type GraphNode as GraphNodeData,
  TechnologySettingType,
  type GraphStructureSettingsInput,
  useGenerateExperimentGraphMutation,
  useExperimentQuery,
  useTechnologiesQuery,
  useUpdateExperimentMutation,
} from './graphql';
import { applyFlowNodePositionOverrides, buildFlowElements } from './utils/flow';
import { type RequiredSetting } from './utils/draft';
import { toGraphNodeInput } from './utils/toGraphNodeInput';
import { GraphDraftEditor, type GraphDraftApi } from './components/GraphDraftEditor';
import { buildStageSelectionsFromNodes } from './utils/buildStageSelectionsFromNodes';
import { normalizeGraphNodes } from './utils/normalizeGraphNodes';
import { buildSettingsMap, settingsRecordToList } from './utils/settings';
import { getAllowedStages, isClassificationStage } from './utils/stage';
import {
  buildTechnologyIndex,
  getTechnologyDisplayName,
  getTechnologyStorageLabel,
  getDefaultTechnologyForStage,
  findTechnologyStage,
  resolveTechnology,
} from './utils/technology';
import { createObjectId } from './utils/createObjectId';
import type {
  ExperimentGraphConstructorProps,
  FlatGraphNode,
  NodeDraft,
  NodeModalState,
  StageSelection,
  TechnologyIndex,
} from './ExperimentGraphConstructor.types';

type ExperimentQueryResult = ReturnType<typeof useExperimentQuery>;
type UpdateExperimentMutation = ReturnType<typeof useUpdateExperimentMutation>;

type GraphConstructorViewProps = {
  experimentId: string;
  draft: GraphDraftApi;
  experiment: NonNullable<ExperimentQueryResult['data']>['experiment'] | undefined;
  loading: boolean;
  error: ExperimentQueryResult['error'];
  technologyIndex: TechnologyIndex;
  technologiesLoading: boolean;
  technologiesError: ReturnType<typeof useTechnologiesQuery>['error'];
  techReady: boolean;
  isExperimentLocked: boolean;
  updateGraph: UpdateExperimentMutation[0];
  graphUpdating: boolean;
  graphUpdateError: UpdateExperimentMutation[1]['error'];
};

/**
 * Loads the experiment and the technologies and writes the graph. The draft itself lives in
 * GraphDraftEditor (a class component); the page is drawn by GraphConstructorView.
 */
const ExperimentGraphConstructor: FC<ExperimentGraphConstructorProps> = ({ experimentId }) => {
  const { locale, messages } = useI18n();
  const { data, loading, error } = useExperimentQuery({
    variables: { _id: experimentId },
    skip: !experimentId,
    fetchPolicy: 'cache-and-network',
  });
  const {
    data: technologiesData,
    loading: technologiesLoading,
    error: technologiesError,
  } = useTechnologiesQuery();
  const [updateGraph, { loading: graphUpdating, error: graphUpdateError }] =
    useUpdateExperimentMutation();

  const experiment = data?.experiment;
  const technologies = technologiesData?.technologies ?? [];
  const technologiesKey = useMemo(
    () =>
      technologies
        .map((technology) => {
          const settingsKey = technology.settings
            .map((setting) => {
              const options = setting.options?.join(',') ?? '';
              return `${setting.key}:${setting.type}:${setting.defaultValue ?? ''}:${
                setting.required ? '1' : '0'
              }:${options}`;
            })
            .join('|');
          return `${technology._id}:${technology.stage}:${technology.name}:${technology.displayName ?? ''}:${locale}:${settingsKey}`;
        })
        .join('||'),
    [locale, technologies]
  );
  const technologyIndex = useMemo(
    () => buildTechnologyIndex(technologies, locale),
    [locale, technologiesKey]
  );
  const techReady = !technologiesLoading && !technologiesError && technologies.length > 0;
  const isExperimentLocked =
    experiment?.status === ExperimentStatus.computing ||
    experiment?.status === ExperimentStatus.optimization ||
    experiment?.status === ExperimentStatus.completed;

  const graph = experiment?.graph;
  const serverNodes = useMemo(
    () => (graph ? normalizeGraphNodes(graph.nodes ?? [], technologyIndex, locale) : []),
    [graph, technologyIndex, locale]
  );

  // The only write of the graph nodes; GraphDraftEditor calls it after its checks have passed.
  const persistNodes = async (nodes: FlatGraphNode[]) => {
    if (!experiment) throw new Error(messages.graph.constructor.experimentNotFound);
    const result = await updateGraph({
      variables: {
        input: {
          _id: experiment._id,
          graphNodes: nodes.map((node) => toGraphNodeInput(node, technologyIndex)),
        },
      },
    });
    const savedNodes = result.data?.updateExperiment.graph?.nodes;
    return savedNodes ? normalizeGraphNodes(savedNodes, technologyIndex, locale) : nodes;
  };

  return (
    <GraphDraftEditor
      key={experimentId}
      serverNodes={serverNodes}
      locked={isExperimentLocked}
      locale={locale}
      messages={messages.graph.constructor}
      persist={persistNodes}
    >
      {(draft) => (
        <GraphConstructorView
          experimentId={experimentId}
          draft={draft}
          experiment={experiment}
          loading={loading}
          error={error}
          technologyIndex={technologyIndex}
          technologiesLoading={technologiesLoading}
          technologiesError={technologiesError}
          techReady={techReady}
          isExperimentLocked={isExperimentLocked}
          updateGraph={updateGraph}
          graphUpdating={graphUpdating}
          graphUpdateError={graphUpdateError}
        />
      )}
    </GraphDraftEditor>
  );
};

const GraphConstructorView: FC<GraphConstructorViewProps> = ({
  experimentId,
  draft,
  experiment,
  loading,
  error,
  technologyIndex,
  technologiesLoading,
  technologiesError,
  techReady,
  isExperimentLocked,
  updateGraph,
  graphUpdating,
  graphUpdateError,
}) => {
  const { locale, messages } = useI18n();
  const location = useLocation();
  const [generateGraph, { loading: graphGenerating, error: graphGenerateError }] =
    useGenerateExperimentGraphMutation();

  const isGraphBusy = graphUpdating || graphGenerating || draft.saving;
  const graphActionsDisabled = isGraphBusy || !techReady || isExperimentLocked;
  const graphInspectionDisabled = isGraphBusy || !techReady;

  const graph = experiment?.graph;
  const graphSettings = graph?.settings ?? null;
  const graphNodes = draft.nodes;
  const [collapsedNodeIds, setCollapsedNodeIds] = useState<Set<string>>(new Set());
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [modalState, setModalState] = useState<NodeModalState>(null);
  const [draftNode, setDraftNode] = useState<NodeDraft | null>(null);
  const [autoSelections, setAutoSelections] = useState<StageSelection>({});
  const [autoModalOpen, setAutoModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [nodePositionOverrides, setNodePositionOverrides] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const openedSettingsRef = useRef(false);

  useEffect(() => {
    if (!selectedNodeId) return;
    if (graphNodes.some((node) => node._id === selectedNodeId)) return;
    setSelectedNodeId(null);
  }, [graphNodes, selectedNodeId]);

  useEffect(() => {
    setCollapsedNodeIds((prev) => {
      if (prev.size === 0) return prev;
      const existingNodeIds = new Set(graphNodes.map((node) => node._id));
      const parentNodeIds = new Set(
        graphNodes
          .map((node) => node.parentId)
          .filter((parentId): parentId is string => Boolean(parentId))
      );
      const next = new Set<string>();
      prev.forEach((nodeId) => {
        if (existingNodeIds.has(nodeId) && parentNodeIds.has(nodeId)) next.add(nodeId);
      });
      return next.size === prev.size ? prev : next;
    });
  }, [graphNodes]);

  useEffect(() => {
    setNodePositionOverrides((prev) => {
      const existingNodeIds = new Set(graphNodes.map((node) => node._id));
      const nextEntries = Object.entries(prev).filter(([nodeId]) => existingNodeIds.has(nodeId));
      if (nextEntries.length === Object.keys(prev).length) {
        return prev;
      }
      return Object.fromEntries(nextEntries);
    });
  }, [graphNodes]);

  const getNodeStage = (nodeId?: string | null) => {
    if (!nodeId) return null;
    return graphNodes.find((item) => item._id === nodeId)?.stage ?? null;
  };

  const getParentStage = (nodeId?: string | null) => {
    if (!nodeId) return null;
    const node = graphNodes.find((item) => item._id === nodeId);
    return getNodeStage(node?.parentId);
  };

  const handleDraftStageChange = (stage: ClassificationStage) => {
    if (!draftNode) return;
    const nextTechnology = getDefaultTechnologyForStage(technologyIndex, stage);
    if (!nextTechnology) return;
    setDraftNode({
      stage,
      technologyName: nextTechnology.name,
      settings: buildSettingsMap(nextTechnology.settings, undefined),
    });
  };

  const handleDraftTechnologyChange = (value: string) => {
    if (!draftNode) return;
    const nextTechnology = technologyIndex.byStageName.get(`${draftNode.stage}:${value}`);
    if (!nextTechnology) return;
    setDraftNode({
      stage: draftNode.stage,
      technologyName: nextTechnology.name,
      settings: buildSettingsMap(nextTechnology.settings, undefined),
    });
  };

  const handleDraftSettingChange = (key: string, value: string) => {
    setDraftNode((prev) =>
      prev
        ? {
            ...prev,
            settings: {
              ...prev.settings,
              [key]: value,
            },
          }
        : prev
    );
  };

  const openAddModal = (parentId: string | null) => {
    if (graphActionsDisabled) return;
    const allowedStages = getAllowedStages(getNodeStage(parentId));
    const stage =
      allowedStages.find((candidate) =>
        Boolean(getDefaultTechnologyForStage(technologyIndex, candidate))
      ) ?? null;
    if (!stage) return;
    const defaultTechnology = getDefaultTechnologyForStage(technologyIndex, stage);
    if (!defaultTechnology) return;
    setDraftNode({
      stage,
      technologyName: defaultTechnology.name,
      settings: buildSettingsMap(defaultTechnology.settings, undefined),
    });
    setSelectedNodeId(parentId);
    draft.clearDraftError();
    setModalState({ type: 'add', parentId });
  };

  const openEditModal = (nodeId: string) => {
    if (isGraphBusy || !techReady) return;
    const node = graphNodes.find((item) => item._id === nodeId);
    if (!node) return;
    const stage = node.stage ?? DEFAULT_STAGE;
    const resolvedTechnology = resolveTechnology(
      technologyIndex,
      stage,
      node.technology,
      node.label
    );
    const technologyName = resolvedTechnology?.name ?? node.technology ?? node.label ?? '';
    const currentSettings = settingsRecordToList(node.settings);
    setDraftNode({
      stage,
      technologyName,
      settings: buildSettingsMap(resolvedTechnology?.settings, currentSettings),
    });
    setSelectedNodeId(nodeId);
    draft.clearDraftError();
    setModalState({ type: 'edit', nodeId });
  };

  const openDeleteModal = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    draft.clearDraftError();
    setModalState({ type: 'delete', nodeId });
  };

  const handleToggleCollapse = (nodeId: string) => {
    if (graphActionsDisabled) return;
    const isCollapsing = !collapsedNodeIds.has(nodeId);
    if (isCollapsing && selectedNodeId && selectedNodeId !== nodeId) {
      const byId = new Map(graphNodes.map((node) => [node._id, node] as const));
      let currentParentId = byId.get(selectedNodeId)?.parentId ?? null;
      while (currentParentId) {
        if (currentParentId === nodeId) {
          setSelectedNodeId(nodeId);
          break;
        }
        currentParentId = byId.get(currentParentId)?.parentId ?? null;
      }
    }
    setCollapsedNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  };

  const closeModal = () => {
    setModalState(null);
    setDraftNode(null);
    draft.clearDraftError();
  };

  const openSettingsModal = () => {
    if (!experiment) return;
    setSettingsModalOpen(true);
  };

  const closeSettingsModal = () => {
    setSettingsModalOpen(false);
  };

  useEffect(() => {
    const state = location.state as { openSettings?: boolean } | null;
    if (!state?.openSettings || openedSettingsRef.current) return;
    if (!experiment) {
      return;
    }
    openSettingsModal();
    openedSettingsRef.current = true;
  }, [experiment, location.state]);

  const openResetModal = () => {
    setResetModalOpen(true);
  };

  const closeResetModal = () => {
    setResetModalOpen(false);
  };

  // Takes a graph the backend has already saved (auto-fill) as the saved version and the draft.
  const applyGraphUpdate = (nodes?: GraphNodeData[], nextActiveId?: string | null) => {
    if (!nodes) return;
    const normalized = normalizeGraphNodes(nodes, technologyIndex, locale);
    draft.acceptSavedGraph(normalized, {
      variant: 'success',
      message: messages.graph.constructor.graphSaved,
    });
    if (typeof nextActiveId === 'string' && normalized.some((node) => node._id === nextActiveId)) {
      setSelectedNodeId(nextActiveId);
      return;
    }
    setSelectedNodeId(normalized[0]?._id ?? null);
  };

  const getRequiredSettings = (): RequiredSetting[] =>
    (draftTechnology?.settings ?? [])
      .filter((setting) => setting.required)
      .map((setting) => ({
        key: setting.key,
        label: getLocalizedTechnologyLabel(setting.label, locale) || setting.label,
      }));

  const draftNodeLabel = () =>
    getTechnologyDisplayName(draftTechnology, locale) ||
    getTechnologyStorageLabel(draftTechnology) ||
    draftNode?.technologyName ||
    '';

  const handleSaveSettings = async (settings: GraphStructureSettingsInput) => {
    if (!experiment || isExperimentLocked) return;
    try {
      await updateGraph({
        variables: {
          input: {
            _id: experiment._id,
            graphSettings: settings,
          },
        },
      });
      closeSettingsModal();
    } catch (_err) {
      // Error state is handled by graphUpdateError.
    }
  };

  // Resetting clears the draft; like every other change it is written by "Save graph".
  const handleResetGraph = () => {
    if (!experiment) return;
    draft.resetDraft();
    setSelectedNodeId(null);
    closeResetModal();
  };

  const handleCreateNode = () => {
    if (!draftNode || modalState?.type !== 'add') return;
    const nodeId = createObjectId();
    const result = draft.addNode({
      parentId: modalState.parentId,
      node: {
        _id: nodeId,
        label: draftNodeLabel(),
        technology: draftNode.technologyName,
        stage: draftNode.stage,
        type: DEFAULT_NODE_TYPE,
        settings: draftNode.settings,
      },
      requiredSettings: getRequiredSettings(),
      technologyStage: findTechnologyStage(
        technologyIndex,
        draftNode.stage,
        draftNode.technologyName
      ),
    });
    // A refused node keeps the dialog open with the reason (draft.draftError).
    if (!result.ok) return;
    setSelectedNodeId(nodeId);
    closeModal();
  };

  const handleUpdateNode = () => {
    if (!draftNode || modalState?.type !== 'edit') return;
    const result = draft.updateNode({
      nodeId: modalState.nodeId,
      changes: {
        stage: draftNode.stage,
        technology: draftNode.technologyName,
        label: draftNodeLabel(),
        settings: draftNode.settings,
      },
      requiredSettings: getRequiredSettings(),
      technologyStage: findTechnologyStage(
        technologyIndex,
        draftNode.stage,
        draftNode.technologyName
      ),
    });
    if (!result.ok) return;
    setSelectedNodeId(modalState.nodeId);
    closeModal();
  };

  const handleDeleteNode = () => {
    if (modalState?.type !== 'delete') return;
    const result = draft.removeNode(modalState.nodeId);
    if (!result.ok) return;
    setSelectedNodeId(result.nextActiveId);
    closeModal();
  };

  const openAutoModal = () => {
    if (graphActionsDisabled) return;
    setAutoSelections(buildStageSelectionsFromNodes(graphNodes, technologyIndex));
    setAutoModalOpen(true);
  };

  const closeAutoModal = () => {
    setAutoModalOpen(false);
  };

  const toggleAutoSelection = (stage: ClassificationStage, technologyId: string) => {
    setAutoSelections((prev) => {
      const next = new Set(prev[stage] ?? []);
      if (next.has(technologyId)) {
        next.delete(technologyId);
      } else {
        next.add(technologyId);
      }
      return {
        ...prev,
        [stage]: Array.from(next),
      };
    });
  };

  const handleGenerateGraph = async () => {
    if (!experiment) return;
    const stages = classificationStages
      .map((stage) => ({
        stage,
        technologyIds: autoSelections[stage] ?? [],
      }))
      .filter((item) => item.technologyIds.length > 0);

    if (!stages.some((item) => item.stage === ClassificationStage.CLASSIFICATION)) {
      return;
    }

    try {
      const result = await generateGraph({
        variables: {
          input: {
            _id: experiment._id,
            stages,
          },
        },
      });
      applyGraphUpdate(result.data?.generateExperimentGraph.graph?.nodes);
      closeAutoModal();
    } catch (_error) {
      // Error state is handled by graphGenerateError.
    }
  };

  // The new node's parent is modalState.parentId itself; an edited node's parent is its parentId.
  const addParentStage = modalState?.type === 'add' ? getNodeStage(modalState.parentId) : null;
  const editParentStage = modalState?.type === 'edit' ? getParentStage(modalState.nodeId) : null;
  const selectableStages =
    modalState?.type === 'add'
      ? getAllowedStages(addParentStage)
      : modalState?.type === 'edit'
        ? getAllowedStages(editParentStage)
        : classificationStages;

  const draftTechnologies = draftNode ? (technologyIndex.byStage.get(draftNode.stage) ?? []) : [];
  const draftTechnology = draftNode
    ? (technologyIndex.byStageName.get(`${draftNode.stage}:${draftNode.technologyName}`) ?? null)
    : null;
  const { flowNodes: baseFlowNodes, flowEdges } = buildFlowElements({
    nodes: graphNodes,
    selectedNodeId,
    collapsedNodeIds,
    graphActionsDisabled,
    graphInspectionDisabled,
    graphUpdating: isGraphBusy,
    onAdd: openAddModal,
    onEdit: openEditModal,
    onDelete: openDeleteModal,
    onToggleCollapse: handleToggleCollapse,
  });
  const flowNodes = useMemo(
    () =>
      applyFlowNodePositionOverrides(baseFlowNodes, nodePositionOverrides, !graphActionsDisabled),
    [baseFlowNodes, graphActionsDisabled, nodePositionOverrides]
  );
  const nodeTypes = useMemo(() => ({ graphNode: GraphNode }), []);
  const classificationSelection = autoSelections[ClassificationStage.CLASSIFICATION] ?? [];
  const canGenerateGraph =
    classificationSelection.length > 0 && !graphActionsDisabled && Boolean(experiment);

  const handleFlowInit = (instance: ReactFlowInstance) => {
    instance.fitView({ padding: 0.2 });
  };

  const handleNodeDragStop: NodeDragHandler = (_event, node: Node) => {
    if (graphActionsDisabled || node.id === 'graph-root') return;
    setNodePositionOverrides((prev) => ({
      ...prev,
      [node.id]: { x: node.position.x, y: node.position.y },
    }));
  };

  const backHref = experiment?._id
    ? `/app/experiments/${experiment._id}`
    : experimentId
      ? `/app/experiments/${experimentId}`
      : '/app/experiments';

  return (
    <div className="constructor-page">
      <header className="constructor-topbar">
        <Link className="btn ghost" to={backHref}>
          {messages.graph.constructor.back}
        </Link>
        <button
          className="btn primary"
          type="button"
          onClick={openAutoModal}
          disabled={!techReady || graphActionsDisabled}
        >
          {messages.graph.constructor.autoFill}
        </button>
        <button
          className="btn ghost"
          type="button"
          onClick={openSettingsModal}
          disabled={!experiment}
        >
          {isExperimentLocked
            ? messages.graph.constructor.viewSettings
            : messages.graph.constructor.editSettings}
        </button>
        <button
          className="btn danger"
          type="button"
          onClick={openResetModal}
          disabled={graphActionsDisabled || graphNodes.length === 0}
        >
          {messages.graph.constructor.resetGraph}
        </button>
        <div className="constructor-save-group">
          {draft.hasUnsavedChanges && (
            <span className="muted small">{messages.graph.constructor.unsavedChanges}</span>
          )}
          <button
            className="btn ghost"
            type="button"
            onClick={draft.discardChanges}
            disabled={!draft.hasUnsavedChanges || isGraphBusy}
          >
            {messages.graph.constructor.discardChanges}
          </button>
          <button
            className="btn primary"
            type="button"
            onClick={() => void draft.save()}
            disabled={!draft.hasUnsavedChanges || graphActionsDisabled}
          >
            {draft.saving
              ? messages.graph.constructor.savingGraph
              : messages.graph.constructor.saveGraph}
          </button>
        </div>
      </header>
      <div className="constructor-canvas">
        {!experimentId && <p className="error">{messages.graph.constructor.missingExperimentId}</p>}
        {loading && !experiment && (
          <p className="muted">{messages.graph.constructor.loadingExperiment}</p>
        )}
        {error && <p className="error">Помилка: {error.message}</p>}
        {!loading && !error && !experiment && (
          <p className="error">{messages.graph.constructor.experimentNotFound}</p>
        )}

        {draft.feedback && <Alert variant={draft.feedback.variant}>{draft.feedback.message}</Alert>}
        {experiment && (
          <div className="constructor-chart">
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={nodeTypes}
              onInit={handleFlowInit}
              onNodeDragStop={handleNodeDragStop}
              nodesDraggable={!graphActionsDisabled}
              nodesConnectable={false}
              zoomOnDoubleClick={false}
              className="constructor-flow"
              proOptions={{ hideAttribution: true }}
            />
            {technologiesLoading && (
              <p className="muted small">{messages.graph.constructor.loadingTechnologies}</p>
            )}
            {technologiesError && (
              <p className="error small">
                {messages.graph.constructor.technologiesError}: {technologiesError.message}
              </p>
            )}
            {graphGenerateError && (
              <p className="error small">
                {messages.graph.constructor.autoFillError}: {graphGenerateError.message}
              </p>
            )}
          </div>
        )}
      </div>

      <Modal
        open={modalState?.type === 'add' || modalState?.type === 'edit'}
        title={
          modalState?.type === 'edit'
            ? isExperimentLocked
              ? messages.graph.constructor.viewNodeTitle
              : messages.graph.constructor.editNodeTitle
            : messages.graph.constructor.addNodeTitle
        }
        onClose={closeModal}
      >
        {draftNode ? (
          <form
            className="node-modal"
            onSubmit={(event) => {
              event.preventDefault();
              if (modalState?.type === 'edit') {
                handleUpdateNode();
                return;
              }
              handleCreateNode();
            }}
          >
            <div className="form-group">
              <label htmlFor="node-stage">{messages.graph.constructor.classificationStage}</label>
              <select
                id="node-stage"
                value={draftNode.stage}
                onChange={(event) => {
                  const value = event.target.value;
                  if (!isClassificationStage(value)) return;
                  if (value === draftNode.stage) return;
                  handleDraftStageChange(value);
                }}
                disabled={graphActionsDisabled || selectableStages.length === 0}
              >
                <option value="" disabled>
                  {messages.graph.constructor.selectStage}
                </option>
                {selectableStages.map((stage) => (
                  <option
                    key={stage}
                    value={stage}
                    disabled={(technologyIndex.byStage.get(stage)?.length ?? 0) === 0}
                  >
                    {getStageLabels()[stage]}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="node-technology">{messages.graph.constructor.technology}</label>
              <select
                id="node-technology"
                value={draftNode.technologyName}
                onChange={(event) => handleDraftTechnologyChange(event.target.value)}
                disabled={graphActionsDisabled || draftTechnologies.length === 0}
              >
                <option value="" disabled>
                  {messages.graph.constructor.selectTechnology}
                </option>
                {draftTechnologies.map((technology) => (
                  <option key={technology._id} value={technology.name}>
                    {getTechnologyDisplayName(technology, locale)}
                  </option>
                ))}
              </select>
            </div>
            {draftTechnology && draftTechnology.settings.length > 0 && (
              <>
                <div className="form-divider">{messages.graph.constructor.settings}</div>
                <div className="node-settings">
                  {draftTechnology.settings.map((setting) => {
                    const settingId = `draft-${setting.key}`;
                    const value = draftNode.settings[setting.key] ?? '';
                    if (setting.type === TechnologySettingType.BOOLEAN) {
                      return (
                        <CheckboxField
                          key={setting.key}
                          id={settingId}
                          label={`${
                            getLocalizedTechnologyLabel(setting.label, locale) || setting.label
                          }${setting.required ? ' *' : ''}`}
                          checked={value === 'true'}
                          onChange={(event) =>
                            handleDraftSettingChange(
                              setting.key,
                              event.target.checked ? 'true' : 'false'
                            )
                          }
                          disabled={isGraphBusy || isExperimentLocked}
                        />
                      );
                    }
                    if (setting.type === TechnologySettingType.SELECT) {
                      const options = setting.options ?? [];
                      return (
                        <div className="form-group" key={setting.key}>
                          <label htmlFor={settingId}>
                            {getLocalizedTechnologyLabel(setting.label, locale) || setting.label}
                            {setting.required ? ' *' : ''}
                          </label>
                          <select
                            id={settingId}
                            value={value}
                            onChange={(event) =>
                              handleDraftSettingChange(setting.key, event.target.value)
                            }
                            disabled={isGraphBusy || isExperimentLocked || options.length === 0}
                            required={Boolean(setting.required)}
                          >
                            <option value="" disabled>
                              {messages.graph.constructor.selectValue}
                            </option>
                            {options.map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }
                    const inputType =
                      setting.type === TechnologySettingType.NUMBER ? 'number' : 'text';
                    return (
                      <InputControl
                        key={setting.key}
                        id={settingId}
                        label={`${
                          getLocalizedTechnologyLabel(setting.label, locale) || setting.label
                        }${setting.required ? ' *' : ''}`}
                        type={inputType}
                        value={value}
                        onChange={(event) =>
                          handleDraftSettingChange(setting.key, event.target.value)
                        }
                        placeholder={
                          setting.placeholder
                            ? getLocalizedTechnologyLabel(setting.placeholder, locale)
                            : undefined
                        }
                        required={Boolean(setting.required)}
                        disabled={isGraphBusy || isExperimentLocked}
                      />
                    );
                  })}
                </div>
              </>
            )}
            {draft.draftError && <Alert variant="error">{draft.draftError}</Alert>}
            <div className="graph-panel-actions">
              <button className="btn ghost" type="button" onClick={closeModal}>
                {isExperimentLocked
                  ? messages.graph.constructor.close
                  : messages.graph.constructor.cancel}
              </button>
              {!isExperimentLocked ? (
                <button
                  className="btn primary"
                  type="submit"
                  disabled={isGraphBusy || graphActionsDisabled}
                >
                  {modalState?.type === 'edit'
                    ? messages.graph.constructor.save
                    : messages.graph.constructor.create}
                </button>
              ) : null}
            </div>
          </form>
        ) : null}
      </Modal>

      <Modal
        open={modalState?.type === 'delete'}
        title={messages.graph.constructor.deleteNodeTitle}
        onClose={closeModal}
      >
        <div className="node-modal">
          <p>{messages.graph.constructor.deleteNodeConfirm}</p>
          {draft.draftError && <Alert variant="error">{draft.draftError}</Alert>}
          <div className="graph-panel-actions">
            <button className="btn ghost" type="button" onClick={closeModal}>
              {messages.graph.constructor.cancel}
            </button>
            <button
              className="btn danger"
              type="button"
              onClick={handleDeleteNode}
              disabled={isGraphBusy || isExperimentLocked}
            >
              {messages.graph.constructor.delete}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={autoModalOpen}
        title={messages.graph.constructor.autoFillTitle}
        onClose={closeAutoModal}
      >
        <div className="node-modal">
          <Alert variant="info">{messages.graph.constructor.autoFillHint}</Alert>
          {classificationStages.map((stage) => {
            const stageTechnologies = technologyIndex.byStage.get(stage) ?? [];
            const selectedIds = autoSelections[stage] ?? [];
            return (
              <div key={stage}>
                <div className="form-divider auto-stage-divider">{getStageLabels()[stage]}</div>
                {stageTechnologies.length === 0 ? (
                  <p className="muted small">{messages.graph.constructor.noStageTechnologies}</p>
                ) : (
                  stageTechnologies.map((technology) => {
                    const inputId = `auto-${stage}-${technology._id}`;
                    return (
                      <CheckboxField
                        key={technology._id}
                        id={inputId}
                        label={getTechnologyDisplayName(technology, locale)}
                        checked={selectedIds.includes(technology._id)}
                        onChange={() => toggleAutoSelection(stage, technology._id)}
                        disabled={graphGenerating || isExperimentLocked}
                      />
                    );
                  })
                )}
              </div>
            );
          })}
          {graphGenerateError && (
            <p className="error">
              {messages.graph.constructor.autoFillError}: {graphGenerateError.message}
            </p>
          )}

          <div className="graph-panel-actions">
            <button className="btn ghost" type="button" onClick={closeAutoModal}>
              {messages.graph.constructor.cancel}
            </button>
            <button
              className="btn primary"
              type="button"
              onClick={() => void handleGenerateGraph()}
              disabled={!canGenerateGraph}
            >
              {graphGenerating
                ? messages.graph.constructor.autoFillLoading
                : messages.graph.constructor.generate}
            </button>
          </div>
        </div>
      </Modal>

      <GraphSettingsModal
        open={settingsModalOpen}
        settings={graphSettings}
        onClose={closeSettingsModal}
        onSave={handleSaveSettings}
        isBusy={isGraphBusy}
        isLocked={isExperimentLocked}
        errorMessage={graphUpdateError?.message ?? null}
      />

      <Modal
        open={resetModalOpen}
        title={messages.graph.constructor.resetGraphTitle}
        onClose={closeResetModal}
      >
        <div className="node-modal">
          <p>{messages.graph.constructor.resetGraphConfirm}</p>
          <div className="graph-panel-actions">
            <button className="btn ghost" type="button" onClick={closeResetModal}>
              {messages.graph.constructor.cancel}
            </button>
            <button
              className="btn danger"
              type="button"
              onClick={handleResetGraph}
              disabled={isGraphBusy || isExperimentLocked}
            >
              {messages.graph.constructor.resetGraph}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
export default ExperimentGraphConstructor;
