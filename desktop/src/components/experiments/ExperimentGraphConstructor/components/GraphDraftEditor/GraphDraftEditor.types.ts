import type { ReactNode } from 'react';
import type { AppLocale } from '../../../../../i18n';
import type { Messages } from '../../../../../i18n/en';
import type { FlatGraphNode } from '../../ExperimentGraphConstructor.types';
import type {
  AddDraftNodeInput,
  DraftResult,
  UpdateDraftNodeInput,
  removeDraftNode,
} from '../../utils/draft';

export type DraftFeedback = {
  variant: 'success' | 'error' | 'info';
  message: string;
};

export type ConstructorMessages = Messages['graph']['constructor'];

/** What GraphDraftEditor hands to its children: the draft and the operations on it. */
export type GraphDraftApi = {
  /** The draft the user edits. */
  nodes: FlatGraphNode[];
  /** The last version written to the backend. */
  savedNodes: FlatGraphNode[];
  hasUnsavedChanges: boolean;
  /** The result of the last operation, shown on the page. */
  feedback: DraftFeedback | null;
  /** Why the last add, edit or delete was refused, shown in its dialog. */
  draftError: string | null;
  saving: boolean;
  addNode: (input: AddDraftNodeInput) => DraftResult;
  updateNode: (input: UpdateDraftNodeInput) => DraftResult;
  removeNode: (nodeId: string) => ReturnType<typeof removeDraftNode>;
  resetDraft: () => void;
  discardChanges: () => void;
  /** Checks the draft and writes it; resolves to true when the graph was saved. */
  save: () => Promise<boolean>;
  /** Takes a graph the backend has already saved (auto-fill) as the saved version and the draft. */
  acceptSavedGraph: (nodes: FlatGraphNode[], feedback?: DraftFeedback | null) => void;
  clearDraftError: () => void;
};

export type GraphDraftEditorProps = {
  /** The saved graph as the server has it now. */
  serverNodes: FlatGraphNode[];
  locked: boolean;
  locale: AppLocale;
  messages: ConstructorMessages;
  /** Writes the nodes and resolves to the graph the backend saved; rejects with the reason. */
  persist: (nodes: FlatGraphNode[]) => Promise<FlatGraphNode[]>;
  children: (draft: GraphDraftApi) => ReactNode;
};

export type GraphDraftEditorState = {
  nodes: FlatGraphNode[];
  savedNodes: FlatGraphNode[];
  feedback: DraftFeedback | null;
  draftError: string | null;
  saving: boolean;
};
