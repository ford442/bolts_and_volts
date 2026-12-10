import { useEffect, useRef } from 'react';
import { dispatchHotkey, type HotkeyActions } from '../game/hotkeys';
import { resolveNextLevel } from '../game/session';
import AuthoringReadout from './overlays/AuthoringReadout';
import BootOverlay from './overlays/BootOverlay';
import ControlsPanel from './overlays/ControlsPanel';
import CullReadout from './overlays/CullReadout';
import DialogueOverlay from './overlays/DialogueOverlay';
import LevelCompleteOverlay from './overlays/LevelCompleteOverlay';
import LevelInfoPanel from './overlays/LevelInfoPanel';
import LevelIssuesBanner from './overlays/LevelIssuesBanner';
import PauseOverlay from './overlays/PauseOverlay';
import { useAuthoringTools } from './useAuthoringTools';
import { useGameRuntime } from './useGameRuntime';
import './GameCanvas.css';

/**
 * React shell around the game: the canvas and its overlays. The game itself (module, renderer, level loading, loop)
 * is `useGameRuntime`; the one-shot hotkeys are the table in src/game/hotkeys.ts; per-frame HUD text is written
 * straight to DOM refs, so this component only re-renders on level change, volume, hotkey toggles and level complete.
 */
const GameCanvas = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const abilityHudRef = useRef<HTMLDivElement>(null);
  const cullReadoutRef = useRef<HTMLDivElement>(null);
  const authoring = useAuthoringTools();
  const { state, controls } = useGameRuntime({
    canvasRef,
    abilityHudRef,
    cullReadoutRef,
    authoringOverlay: authoring.actions.overlay,
    cullDebug: authoring.actions.cullDebug,
  });

  // One-shot hotkeys. Held movement keys are read by KeyboardInput in the game loop.
  useEffect(() => {
    const actions: HotkeyActions = {
      restart: controls.restart,
      switchCharacter: controls.switchCharacter,
      togglePause: controls.togglePause,
      selectLevel: controls.selectLevel,
      isPaused: controls.isPaused,
      toggleGrid: authoring.actions.toggleGrid,
      cycleGridStep: authoring.actions.cycleGridStep,
      toggleAuthoring: authoring.actions.toggleAuthoring,
      copyPlatform: authoring.actions.copyPlatform,
      toggleCullDebug: authoring.actions.toggleCullDebug,
      authoringOn: authoring.actions.authoringOn,
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      controls.resumeAudio();
      dispatchHotkey(e, actions);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [controls, authoring.actions]);

  // Keyboard play happens on the canvas: after a click on any other control (dropdown, slider, buttons) focus goes back
  // there, so a later arrow key or Space is not also handled by that control. (KeyboardInput additionally cancels the
  // browser's default action for the game keys, whatever has focus.)
  const focusCanvas = () => canvasRef.current?.focus({ preventScroll: true });

  return (
    <div className="game-root">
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
      />
      <LevelInfoPanel metadata={state.metadata} abilityHudRef={abilityHudRef} />
      {authoring.cullDebug && <CullReadout textRef={cullReadoutRef} />}
      {authoring.state.hud && <AuthoringReadout textRef={authoring.readoutRef} note={authoring.copyNote} />}
      {import.meta.env.DEV && state.issues && <LevelIssuesBanner issues={state.issues} />}
      <div className="game-panel game-level-id">
        level: {state.metadata.id} ({state.currentLevelId})
      </div>
      {state.dialogue && state.phase === 'playing' && <DialogueOverlay dialogue={state.dialogue} onDone={controls.dismissDialogue} />}
      <BootOverlay boot={state.boot} />
      {state.phase === 'paused' && <PauseOverlay onResume={() => { controls.resume(); focusCanvas(); }} />}
      {state.phase === 'complete' && (
        <LevelCompleteOverlay
          // Where Next leads, and nowhere past the last level (no wrap-around).
          route={resolveNextLevel(state.levels, state.currentLevelId)}
          completed={state.completedRun}
          onReload={controls.restart}
          onNext={(levelId) => controls.loadLevel(levelId)}
        />
      )}
    </div>
  );
};

export default GameCanvas;
