/** What the React shell sees of the runtime: the state it shows, the controls it calls, the surface it draws on. */
import type { AuthoringOverlay } from '../../lib/authoring';
import type { DialogueLine } from '../../lib/levelData';
import type { LevelManifestEntry } from '../../lib/levelManifest';
import type { LevelIssueSummary } from '../../lib/levelValidator';
import type { Bindings } from '../bindings';
import type { EditorHost, EditorMode } from '../editorHost';
import type { LevelLoadOptions, LevelMetadata } from '../levelLoader';
import type { ImportOutcome } from '../replayImport';
import type { GhostMode, ReplayStore } from '../replayStore';
import type { LevelBest, MissionResult, SessionPhase } from '../session';
import type { FrameState } from '../snapshot';

/** What the page is waiting on before the first frame: the WASM module, the textures and the first level. */
export type BootState = { phase: 'loading' } | { phase: 'ready' } | { phase: 'error'; message: string };
/** Sounds load beside the game, not before it: `failed` names those that never arrived (they stay silent). */
export type AudioStatus = { pending: boolean; failed: string[] };

/** The finished run's replay: its code to copy, whether it counts for the ghost, and how it compares. */
export type CompletedReplay = {
  code: string;
  /** Began at the spawn (a run resumed from a checkpoint is not comparable, so it is never kept as a best). */
  full: boolean;
  /** This run became the level's best replay (the ghost of the next start). */
  newBest: boolean;
  /** The finish time of the ghost that raced this run, if one did. */
  ghostTicks: number | null;
};

/** The finished run the complete screen shows, with the level's best after it was merged in. */
export type CompletedRun = { run: MissionResult; best: LevelBest; previous: LevelBest | null; replay: CompletedReplay | null };

/** The line on screen; `key` changes with every trigger, so the same line twice restarts its timer. */
export type ShownDialogue = DialogueLine & { key: number };

export type GameRuntimeState = {
  boot: BootState;
  audioStatus: AudioStatus;
  phase: SessionPhase;
  levels: LevelManifestEntry[];
  /** The level being loaded or shown (moves as soon as a load starts). */
  currentLevelId: string;
  metadata: LevelMetadata;
  issues: LevelIssueSummary | null;
  finishedCount: number;
  volume: number;
  /** Set when a level is finished, cleared by the next load. */
  completedRun: CompletedRun | null;
  dialogue: ShownDialogue | null;
  bindings: Bindings;
  /** Best and imported replays and which one the ghost shows. */
  replays: ReplayStore;
  settingsOpen: boolean;
  /** The level being played is not a manifest file (a shared link; the editor's draft): no progress is kept for it. */
  customLevel: { id: string; name: string } | null;
  /** Something to tell the player that is not a level issue (a shared link that could not be opened). */
  notice: string | null;
  /** Set once the game is up at `?edit`: what the level editor drives. */
  editorHost: EditorHost | null;
  /** The editor's mode, or null outside the editor. */
  editorMode: EditorMode | null;
};

/** Stable for the runtime's lifetime; each call acts on whatever game is up (nothing before boot). */
export type GameRuntimeControls = {
  loadLevel(levelId?: string, options?: LevelLoadOptions): void;
  /** Reload the current level from its spawn, fetching the file again (R, Reload). */
  restart(): void;
  /** Zero-based manifest index (1-9); out of range does nothing. */
  selectLevel(index: number): void;
  togglePause(): void;
  resume(): void;
  isPaused(): boolean;
  resetProgress(): void;
  setVolume(volume: number): void;
  /** Browsers start audio suspended until a user gesture: every keydown offers one. */
  resumeAudio(): void;
  /** The dialogue overlay timed out. */
  dismissDialogue(): void;
  /** The settings screen (controls, replays): pauses the game while it is open. */
  openSettings(): void;
  closeSettings(): void;
  /** The tab was hidden: pause a game that is playing. */
  pauseIfPlaying(): void;
  setBindings(bindings: Bindings): void;
  setGhostMode(mode: GhostMode): void;
  /** Check a pasted replay code by playing it, and keep it as the level's imported ghost when it finishes the level. */
  importReplay(text: string): Promise<ImportOutcome>;
  dismissNotice(): void;
};

/** What `start` draws on. The getters and callbacks are read every frame, so they may change on any render. */
export type RuntimeSurface = {
  canvas: HTMLCanvasElement;
  /** Read once, when the loop starts: the loop writes the ability overlay straight into it. */
  abilityHud: () => HTMLDivElement | null;
  cullReadout: () => HTMLDivElement | null;
  /** The authoring overlay for this frame (and the place to update the authoring readout). */
  authoringOverlay: (frame: FrameState) => AuthoringOverlay | null;
  cullDebug: () => boolean;
};
