import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import type { Actions } from '../game/actions';
import { browserPorts } from '../game/runtime/browserPorts';
import { GameRuntime } from '../game/runtime/GameRuntime';
import type { GameRuntimeControls, GameRuntimeState, RuntimeSurface } from '../game/runtime/types';

export type { AudioStatus, BootState, CompletedReplay, CompletedRun, ShownDialogue } from '../game/runtime/types';

/** Read every frame (through a ref), so they may change on any render. */
export type GameRuntimeOptions = {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  abilityHudRef: RefObject<HTMLDivElement | null>;
  cullReadoutRef: RefObject<HTMLDivElement | null>;
  /** The authoring overlay for this frame (and the place to update the authoring readout). */
  authoringOverlay: (frame: Parameters<RuntimeSurface['authoringOverlay']>[0], canvas: HTMLCanvasElement) => ReturnType<RuntimeSurface['authoringOverlay']>;
  cullDebug: () => boolean;
  /** `?edit`: start in the level editor's edit mode (read once, at mount). */
  editMode?: boolean;
};

/**
 * The React adapter over `GameRuntime` (src/game/runtime): one runtime per component, started on its canvas and torn
 * down on unmount. The component re-renders when the runtime's state changes, which is never per frame.
 */
export const useGameRuntime = (options: GameRuntimeOptions): { state: GameRuntimeState; controls: GameRuntimeControls; actions: Actions } => {
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const [runtime] = useState(() => new GameRuntime(browserPorts(), { editMode: options.editMode }));
  const state = useSyncExternalStore(runtime.subscribe, runtime.getState);

  useEffect(() => {
    const canvas = optionsRef.current.canvasRef.current;
    if (!canvas) return;
    return runtime.start({
      canvas,
      abilityHud: () => optionsRef.current.abilityHudRef.current,
      cullReadout: () => optionsRef.current.cullReadoutRef.current,
      authoringOverlay: (frame) => optionsRef.current.authoringOverlay(frame, canvas),
      cullDebug: () => optionsRef.current.cullDebug(),
    });
  }, [runtime]);

  return { state, controls: runtime.controls, actions: runtime.actions };
};
