import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { dispatchHotkey, type HotkeyActions } from '../game/hotkeys';
import { resolveNextLevel, type NextLevel } from '../game/session';
import { readEditRequest } from '../lib/editMode';
import AuthoringReadout from './overlays/AuthoringReadout';
import BootOverlay from './overlays/BootOverlay';
import ControlsPanel from './overlays/ControlsPanel';
import CullReadout from './overlays/CullReadout';
import DialogueOverlay from './overlays/DialogueOverlay';
import LevelCompleteOverlay from './overlays/LevelCompleteOverlay';
import LevelInfoPanel from './overlays/LevelInfoPanel';
import LevelIssuesBanner from './overlays/LevelIssuesBanner';
import PauseOverlay from './overlays/PauseOverlay';
import SettingsOverlay from './overlays/SettingsOverlay';
import TouchControls from './TouchControls';
import { useAuthoringTools } from './useAuthoringTools';
import { useGameRuntime } from './useGameRuntime';
import './GameCanvas.css';

// The level editor (`?edit`): its own chunk, fetched only when asked for.
const LevelEditor = lazy(() => import('../editor/LevelEditor'));

/**
 * React shell around the game: the canvas and its overlays. The game itself (module, renderer, level loading, loop)
 * is `GameRuntime` (src/game/runtime), reached through `useGameRuntime`; the game's keys (move, jump, ability, switch dog, restart, pause) are actions fed by the keyboard,
 * a gamepad and the touch buttons (src/game/actions.ts); the fixed one-shot hotkeys are the table in
 * src/game/hotkeys.ts; per-frame HUD text is written straight to DOM refs, so this component only re-renders on level
 * change, volume, hotkey toggles, level complete and the settings screen.
 */
const GameCanvas = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const abilityHudRef = useRef<HTMLDivElement>(null);
  const cullReadoutRef = useRef<HTMLDivElement>(null);
  const authoring = useAuthoringTools();
  const [editRequest] = useState(() => readEditRequest(window.location.search));
  const { state, controls, actions } = useGameRuntime({
    canvasRef,
    abilityHudRef,
    cullReadoutRef,
    authoringOverlay: authoring.actions.overlay,
    cullDebug: authoring.actions.cullDebug,
    editMode: editRequest.edit,
  });
  const editing = editRequest.edit;

  // The fixed one-shot hotkeys. The game's own keys are actions (see the runtime), not in this table.
  useEffect(() => {
    const hotkeyActions: HotkeyActions = {
      selectLevel: controls.selectLevel,
      toggleGrid: authoring.actions.toggleGrid,
      cycleGridStep: authoring.actions.cycleGridStep,
      toggleAuthoring: authoring.actions.toggleAuthoring,
      copyPlatform: authoring.actions.copyPlatform,
      toggleCullDebug: authoring.actions.toggleCullDebug,
      authoringOn: authoring.actions.authoringOn,
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      controls.resumeAudio();
      // The editor has keys of its own (and level switching would leave it).
      if (!editing) dispatchHotkey(e, hotkeyActions);
    };
    // Browsers start audio on a user gesture: a key, a click or a finger (the touch buttons also call this).
    const handlePointerDown = () => controls.resumeAudio();
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [controls, authoring.actions, editing]);

  // Keyboard play happens on the canvas: after a click on any other control (dropdown, slider, buttons) focus goes back
  // there, so a later arrow key or Space is not also handled by that control. (KeyboardInput additionally cancels the
  // browser's default action for the game keys, whatever has focus.)
  const focusCanvas = () => canvasRef.current?.focus({ preventScroll: true });

  // A level from a link is not on the route: Next leads to the start of the campaign.
  const route: NextLevel = state.customLevel && state.levels[0]
    ? { kind: 'next', level: state.levels[0] }
    : resolveNextLevel(state.levels, state.currentLevelId);
  // The game's Edit link opens the level being played (a shared one through its link).
  const editHref = state.customLevel ? `?edit${window.location.hash}` : `?edit=${encodeURIComponent(state.currentLevelId)}`;
  const rootClass = ['game-root', editing && 'game-root--editor', state.editorMode === 'edit' && 'game-root--editing'].filter(Boolean).join(' ');

  return (
    <div className={rootClass}>
      <canvas
        ref={canvasRef}
        tabIndex={-1}
        className="game-canvas"
        onMouseMove={authoring.actions.onMouseMove}
        onMouseLeave={authoring.actions.onMouseLeave}
      />
      <ControlsPanel
        levels={state.levels}
        currentLevelId={state.currentLevelId}
        onSelectLevel={(levelId) => { controls.loadLevel(levelId); focusCanvas(); }}
        volume={state.volume}
        onVolume={controls.setVolume}
        onVolumeDone={focusCanvas}
        finishedCount={state.finishedCount}
        onResetProgress={() => { controls.resetProgress(); focusCanvas(); }}
        audioStatus={state.audioStatus}
        onOpenSettings={controls.openSettings}
        customLevel={state.customLevel}
        editHref={editHref}
      />
      <LevelInfoPanel metadata={state.metadata} abilityHudRef={abilityHudRef} />
      {authoring.cullDebug && <CullReadout textRef={cullReadoutRef} />}
      {authoring.state.hud && <AuthoringReadout textRef={authoring.readoutRef} note={authoring.copyNote} />}
      {import.meta.env.DEV && state.issues && !editing && <LevelIssuesBanner issues={state.issues} />}
      {state.notice && (
        <div className="game-panel game-notice" role="alert" data-testid="game-notice">
          {state.notice}
          <button type="button" className="game-control" onClick={controls.dismissNotice}>OK</button>
        </div>
      )}
      <div className="game-panel game-level-id">
        level: {state.metadata.id} ({state.currentLevelId})
      </div>
      {state.dialogue && state.phase === 'playing' && <DialogueOverlay dialogue={state.dialogue} onDone={controls.dismissDialogue} />}
      <TouchControls actions={actions} mode={state.bindings.touch} onGesture={controls.resumeAudio} />
      <BootOverlay boot={state.boot} />
      {state.phase === 'paused' && !state.settingsOpen && (
        <PauseOverlay onResume={() => { controls.resume(); focusCanvas(); }} onSettings={controls.openSettings} />
      )}
      {state.phase === 'complete' && (
        <LevelCompleteOverlay
          // Where Next leads, and nowhere past the last level (no wrap-around).
          route={route}
          completed={state.completedRun}
          onReload={controls.restart}
          onNext={(levelId) => controls.loadLevel(levelId)}
        />
      )}
      {state.editorHost && state.editorMode && (
        <Suspense fallback={null}>
          <LevelEditor
            host={state.editorHost}
            mode={state.editorMode}
            requestedLevelId={editRequest.edit ? editRequest.levelId : null}
            currentLevelId={state.currentLevelId}
          />
        </Suspense>
      )}
      {state.settingsOpen && (
        <SettingsOverlay
          levels={state.levels}
          bindings={state.bindings}
          replays={state.replays}
          actions={actions}
          onBindings={controls.setBindings}
          onGhostMode={controls.setGhostMode}
          onImport={controls.importReplay}
          onRace={() => { controls.closeSettings(); controls.restart(); focusCanvas(); }}
          onClose={() => { controls.closeSettings(); focusCanvas(); }}
        />
      )}
    </div>
  );
};

export default GameCanvas;
