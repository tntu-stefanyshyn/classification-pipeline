import { Component, type ReactNode } from 'react';
import type { FlatGraphNode } from '../../ExperimentGraphConstructor.types';
import {
  addDraftNode,
  isSameGraphStructure,
  removeDraftNode,
  updateDraftNode,
  validateGraphForSave,
  type AddDraftNodeInput,
  type DraftOptions,
  type DraftResult,
  type UpdateDraftNodeInput,
} from '../../utils/draft';
import { getGraphSignature } from '../../utils/graph';
import type {
  DraftFeedback,
  GraphDraftApi,
  GraphDraftEditorProps,
  GraphDraftEditorState,
} from './GraphDraftEditor.types';

/**
 * Holds the graph draft of the constructor and the version saved on the backend.
 *
 * Adding, editing and deleting a node, and resetting the graph, change only the draft: each
 * operation is checked first (utils/draft), and a refused one leaves the draft as it was and
 * keeps its reason in draftError. save() is the only write: it checks the draft (every leaf is
 * a classification node, then the construction rules) and calls persist; a failed check or a
 * rejection by the backend keeps the saved version and the draft.
 *
 * The saved version follows serverNodes. The draft follows it only while it has no unsaved
 * changes, so a refetch (or saving the graph settings) does not drop the user's work.
 */
class GraphDraftEditor extends Component<GraphDraftEditorProps, GraphDraftEditorState> {
  private mounted = false;

  /** Set synchronously, so a second click cannot start a second save before the re-render. */
  private saveInFlight = false;

  constructor(props: GraphDraftEditorProps) {
    super(props);
    this.state = {
      nodes: props.serverNodes,
      savedNodes: props.serverNodes,
      feedback: null,
      draftError: null,
      saving: false,
    };
  }

  componentDidMount() {
    this.mounted = true;
  }

  componentWillUnmount() {
    this.mounted = false;
  }

  componentDidUpdate(prevProps: GraphDraftEditorProps) {
    const { serverNodes } = this.props;
    if (prevProps.serverNodes === serverNodes) return;
    if (getGraphSignature(prevProps.serverNodes) === getGraphSignature(serverNodes)) return;
    this.setState((state) => ({
      savedNodes: serverNodes,
      nodes: isSameGraphStructure(state.nodes, state.savedNodes) ? serverNodes : state.nodes,
    }));
  }

  private get draftOptions(): DraftOptions {
    return { locked: this.props.locked, locale: this.props.locale };
  }

  private applyDraftResult(result: DraftResult, message: string) {
    if (!result.ok) {
      this.setState({ draftError: result.error.message });
      return;
    }
    this.setState({
      nodes: result.nodes,
      draftError: null,
      feedback: { variant: 'info', message },
    });
  }

  addNode = (input: AddDraftNodeInput) => {
    const result = addDraftNode(this.state.nodes, input, this.draftOptions);
    this.applyDraftResult(result, this.props.messages.nodeAdded);
    return result;
  };

  updateNode = (input: UpdateDraftNodeInput) => {
    const result = updateDraftNode(this.state.nodes, input, this.draftOptions);
    this.applyDraftResult(result, this.props.messages.nodeUpdated);
    return result;
  };

  removeNode = (nodeId: string) => {
    const result = removeDraftNode(this.state.nodes, nodeId, this.draftOptions);
    this.applyDraftResult(
      result,
      result.ok ? this.props.messages.nodesRemoved(result.removedIds.length) : ''
    );
    return result;
  };

  resetDraft = () => {
    if (this.props.locked) {
      this.setState({
        feedback: { variant: 'error', message: this.props.messages.draftErrors.experimentLocked },
      });
      return;
    }
    this.setState({
      nodes: [],
      draftError: null,
      feedback: { variant: 'info', message: this.props.messages.graphCleared },
    });
  };

  discardChanges = () => {
    this.setState((state) => ({
      nodes: state.savedNodes,
      draftError: null,
      feedback: { variant: 'info', message: this.props.messages.changesDiscarded },
    }));
  };

  save = async () => {
    const { locked, locale, messages, persist } = this.props;
    if (this.saveInFlight || locked) return false;

    const snapshot = this.state.nodes;
    const check = validateGraphForSave(snapshot, locale);
    if (!check.ok) {
      this.setState({
        feedback: { variant: 'error', message: `${messages.saveRejected}: ${check.error.message}` },
      });
      return false;
    }

    this.saveInFlight = true;
    this.setState({ saving: true });
    try {
      const saved = await persist(snapshot);
      if (this.mounted) {
        // A change made while the save was running stays in the draft, unsaved.
        this.setState((state) => ({
          savedNodes: saved,
          nodes: isSameGraphStructure(state.nodes, snapshot) ? saved : state.nodes,
          feedback: { variant: 'success', message: messages.graphSaved },
        }));
      }
      return true;
    } catch (error) {
      if (this.mounted) {
        const reason = error instanceof Error ? error.message : String(error);
        this.setState({
          feedback: { variant: 'error', message: `${messages.saveRejected}: ${reason}` },
        });
      }
      return false;
    } finally {
      this.saveInFlight = false;
      if (this.mounted) this.setState({ saving: false });
    }
  };

  acceptSavedGraph = (nodes: FlatGraphNode[], feedback: DraftFeedback | null = null) => {
    this.setState({ nodes, savedNodes: nodes, draftError: null, feedback });
  };

  clearDraftError = () => {
    if (this.state.draftError !== null) this.setState({ draftError: null });
  };

  render(): ReactNode {
    const { nodes, savedNodes, feedback, draftError, saving } = this.state;
    const draft: GraphDraftApi = {
      nodes,
      savedNodes,
      hasUnsavedChanges: !isSameGraphStructure(nodes, savedNodes),
      feedback,
      draftError,
      saving,
      addNode: this.addNode,
      updateNode: this.updateNode,
      removeNode: this.removeNode,
      resetDraft: this.resetDraft,
      discardChanges: this.discardChanges,
      save: this.save,
      acceptSavedGraph: this.acceptSavedGraph,
      clearDraftError: this.clearDraftError,
    };
    return this.props.children(draft);
  }
}

export default GraphDraftEditor;
