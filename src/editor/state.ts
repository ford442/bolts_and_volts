import type { LevelFile } from '../lib/levelSchema';
import type { LevelIssue } from '../lib/levelValidator';
import { emptyDraft, selectionExists } from './document';
import { canRedo, canUndo, commit, createHistory, redo, undo, type History } from './history';
import type { EntityKind, Selection } from './kinds';
import { NEW_SOURCE, type SourceKey } from './storage';

/** The editor's state: the draft with its history, what is selected, the placement tool, the grid. */

/** Grid steps, world units (snap and display). */
export const EDITOR_GRID_STEPS = [1, 0.5, 0.25, 0.1] as const;

export type EditorState = {
  history: History<LevelFile>;
  /** A drag in progress: drawn instead of the present, committed as one step on release. */
  preview: LevelFile | null;
  selection: Selection | null;
  /** Armed from the palette: the next click (or drag) on the canvas places one of these. */
  tool: EntityKind | null;
  source: SourceKey;
  /** For the toolbar: the level's id, the file name... */
  sourceLabel: string;
  /** The draft as opened or last saved: anything else is unsaved. */
  savedDraft: LevelFile | null;
  /** What the opened JSON had that the draft dropped (the validator's report on it). */
  openIssues: LevelIssue[];
  /** A restored autosave rather than the file itself. */
  restored: boolean;
  grid: boolean;
  gridStepIndex: number;
  /** Draw the level's background layers and decor (off: plain backdrop, easier to read). */
  art: boolean;
};

export type EditorAction =
  | { type: 'open'; draft: LevelFile; source: SourceKey; label: string; issues?: LevelIssue[]; restored?: boolean; saved?: LevelFile | null }
  | { type: 'commit'; draft: LevelFile; selection?: Selection | null }
  | { type: 'preview'; draft: LevelFile | null }
  | { type: 'select'; selection: Selection | null }
  | { type: 'tool'; tool: EntityKind | null }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'grid'; grid?: boolean; stepIndex?: number }
  | { type: 'art'; art: boolean }
  | { type: 'saved'; draft: LevelFile; source?: SourceKey; label?: string };

export const initialEditorState = (): EditorState => {
  const draft = emptyDraft();
  return {
    history: createHistory(draft),
    preview: null,
    selection: null,
    tool: null,
    source: NEW_SOURCE,
    sourceLabel: 'new level',
    savedDraft: draft,
    openIssues: [],
    restored: false,
    grid: true,
    gridStepIndex: 1,
    art: true,
  };
};

/** What is drawn and edited: the drag in progress, else the present. */
export const currentDraft = (state: EditorState): LevelFile => state.preview ?? state.history.present;

export const isDirty = (state: EditorState): boolean => state.history.present !== state.savedDraft;

export const gridStep = (state: EditorState): number => EDITOR_GRID_STEPS[state.gridStepIndex] ?? 0.5;

/** A selection that no longer exists in `draft` (an undo removed it) is dropped. */
const keepSelection = (draft: LevelFile, selection: Selection | null): Selection | null =>
  selectionExists(draft, selection) ? selection : null;

export const editorReducer = (state: EditorState, action: EditorAction): EditorState => {
  switch (action.type) {
    case 'open':
      return {
        ...state,
        history: createHistory(action.draft),
        preview: null,
        selection: null,
        tool: null,
        source: action.source,
        sourceLabel: action.label,
        savedDraft: action.saved === undefined ? action.draft : action.saved,
        openIssues: action.issues ?? [],
        restored: action.restored ?? false,
      };
    case 'commit': {
      const history = commit(state.history, action.draft);
      const selection = action.selection === undefined ? state.selection : action.selection;
      return { ...state, history, preview: null, selection: keepSelection(action.draft, selection) };
    }
    case 'preview':
      return { ...state, preview: action.draft };
    case 'select':
      return { ...state, selection: keepSelection(currentDraft(state), action.selection) };
    case 'tool':
      return { ...state, tool: action.tool };
    case 'undo':
    case 'redo': {
      if (state.preview) return state;
      if (action.type === 'undo' ? !canUndo(state.history) : !canRedo(state.history)) return state;
      const history = action.type === 'undo' ? undo(state.history) : redo(state.history);
      return { ...state, history, selection: keepSelection(history.present, state.selection) };
    }
    case 'grid':
      return {
        ...state,
        grid: action.grid ?? state.grid,
        gridStepIndex: action.stepIndex === undefined ? state.gridStepIndex : action.stepIndex % EDITOR_GRID_STEPS.length,
      };
    case 'art':
      return { ...state, art: action.art };
    case 'saved':
      return {
        ...state,
        savedDraft: action.draft,
        restored: false,
        source: action.source ?? state.source,
        sourceLabel: action.label ?? state.sourceLabel,
      };
  }
};
