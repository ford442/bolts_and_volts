/**
 * The rules of a play session, as one pure transition function: what pauses the simulation, what lifts the pause, and
 * what a Pause or Restart press means where. No React, no DOM, no game; `GameRuntime` feeds it events.
 *
 * The state is four independent facts rather than one enum, because they overlap: the settings screen can be open over
 * a paused game, the complete screen or a playtest, and a playtest can be paused. `phaseOf` names the one in front.
 */
import type { ShellAction } from '../actions';
import type { EditorMode } from '../editorHost';
import type { SessionPhase } from '../session';

export type SessionState = {
  /** `play` outside the level editor; in it, `edit` (the simulation stands still) or `playtest`. */
  readonly mode: 'play' | EditorMode;
  /** `complete` is a pause the player cannot toggle out of: only loading a level ends it. */
  readonly run: SessionPhase;
  /** The settings screen, when open. `resumeOnClose`: opening it paused a game that was playing. */
  readonly settings: { readonly resumeOnClose: boolean } | null;
  /** The playtest reached a goal: the simulation waits for the editor. */
  readonly playtestDone: boolean;
};

export type SessionEvent =
  /** The pause key or button. */
  | { type: 'pause-toggled' }
  /** Resume was pressed. */
  | { type: 'resumed' }
  /** A level load that nothing newer replaced has finished. */
  | { type: 'level-loaded' }
  | { type: 'tab-hidden' }
  | { type: 'settings-opened' }
  | { type: 'settings-closed' }
  | { type: 'goal-reached' }
  /** The simulation holds a freshly loaded level. */
  | { type: 'sim-loaded' }
  /** The editor switched between editing and playtesting. */
  | { type: 'editor-mode-set'; mode: EditorMode }
  /** The editor asked to play its draft. */
  | { type: 'playtest-started' };

export const initialSession = (editMode: boolean): SessionState => ({
  mode: editMode ? 'edit' : 'play',
  run: 'playing',
  settings: null,
  playtestDone: false,
});

/** `state` itself when nothing in `patch` differs, so an event that changes nothing is visibly a no-op. */
const next = (state: SessionState, patch: Partial<SessionState>): SessionState =>
  (Object.keys(patch) as (keyof SessionState)[]).every((key) => Object.is(state[key], patch[key])) ? state : { ...state, ...patch };

const pause = (run: SessionPhase): SessionPhase => (run === 'playing' ? 'paused' : run);
const resume = (state: SessionState): SessionState => next(state, { run: 'playing' });

type Transitions = {
  [Type in SessionEvent['type']]: (state: SessionState, event: Extract<SessionEvent, { type: Type }>) => SessionState;
};

const TRANSITIONS: Transitions = {
  'pause-toggled': (state) => (state.run === 'complete' ? state : next(state, { run: state.run === 'paused' ? 'playing' : 'paused' })),
  resumed: resume,
  // Also under the settings screen, when the load began before it opened (a slow fetch): the game then plays behind it.
  'level-loaded': resume,
  // The editor's edit mode has nothing running to pause.
  'tab-hidden': (state) => (state.mode === 'edit' ? state : next(state, { run: pause(state.run) })),
  'settings-opened': (state) => (state.settings
    ? state
    : next(state, { settings: { resumeOnClose: state.run === 'playing' }, run: pause(state.run) })),
  'settings-closed': (state) => (state.settings
    ? next(state, { settings: null, run: state.settings.resumeOnClose && state.run === 'paused' ? 'playing' : state.run })
    : state),
  // A playtest's goal is the editor's business: no complete screen, the simulation just waits.
  'goal-reached': (state) => next(state, state.mode === 'playtest' ? { playtestDone: true } : { run: 'complete' }),
  'sim-loaded': (state) => next(state, { playtestDone: false }),
  'editor-mode-set': (state, { mode }) => next(state, { mode, playtestDone: false, ...(mode === 'edit' ? { run: 'playing' as const } : {}) }),
  'playtest-started': (state) => next(state, { mode: 'playtest' }),
};

export const transition = (state: SessionState, event: SessionEvent): SessionState =>
  (TRANSITIONS[event.type] as (state: SessionState, event: SessionEvent) => SessionState)(state, event);

export type PhaseName = 'playing' | 'paused' | 'complete' | 'settings' | 'editor-edit' | 'playtest';

/** What is in front: the settings screen over the editor's mode over the run. */
export const phaseOf = (state: SessionState): PhaseName => {
  if (state.settings) return 'settings';
  if (state.mode === 'edit') return 'editor-edit';
  return state.mode === 'playtest' ? 'playtest' : state.run;
};

/** What the game loop reads each frame: true while no tick may run. */
export const isSimPaused = (state: SessionState): boolean => state.run !== 'playing' || state.mode === 'edit' || state.playtestDone;

export type ShellRoute = 'editor' | 'close-settings' | 'toggle-pause' | 'restart' | 'ignore';

/** Where a Pause (Esc) or Restart (R) press from any device goes. */
export const routeShellAction = (state: SessionState, action: ShellAction): ShellRoute => {
  // In the editor they are the editor's (back to editing, play again).
  if (state.mode !== 'play') return 'editor';
  if (state.settings) return action === 'pause' ? 'close-settings' : 'ignore';
  return action === 'pause' ? 'toggle-pause' : 'restart';
};

/** The parts of the session the React shell shows. */
export const sessionView = (state: SessionState): { phase: SessionPhase; settingsOpen: boolean; editorMode: EditorMode | null } => ({
  phase: state.run,
  settingsOpen: state.settings !== null,
  editorMode: state.mode === 'play' ? null : state.mode,
});
