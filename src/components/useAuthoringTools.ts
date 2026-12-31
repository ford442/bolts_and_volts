import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type { FrameState } from '../game/snapshot';
import { formatGpuInfo, type GpuInfo } from '../gl/context';
import {
  GRID_STEPS,
  INITIAL_AUTHORING_STATE,
  cycleGridStep,
  platformSnippet,
  screenToWorld,
  snapToGrid,
  viewSize,
  type AuthoringOverlay,
  type AuthoringState,
} from '../lib/authoring';

const COPY_NOTE_MS = 2000;

/**
 * Level-authoring aids (G grid, Shift+G grid step, H authoring mode, P copy platform JSON) and the K cull debug
 * toggle. The refs are what the game loop and the hotkeys read; React state mirrors them for the readouts, and
 * changes only on a toggle.
 */
export const useAuthoringTools = () => {
  const stateRef = useRef<AuthoringState>(INITIAL_AUTHORING_STATE);
  const [state, setState] = useState<AuthoringState>(INITIAL_AUTHORING_STATE);
  const cullDebugRef = useRef(false);
  const [cullDebug, setCullDebug] = useState(false);
  const [copyNote, setCopyNote] = useState('');
  const copyNoteTimer = useRef<number | undefined>(undefined);
  // Cursor as a fraction of the canvas content box, and its world position snapped to the grid (set every frame).
  const mouseRef = useRef<{ u: number; v: number } | null>(null);
  const snappedRef = useRef<{ x: number; y: number } | null>(null);
  const readoutRef = useRef<HTMLDivElement>(null);

  useEffect(() => () => window.clearTimeout(copyNoteTimer.current), []);

  const update = useCallback((change: (current: AuthoringState) => AuthoringState) => {
    stateRef.current = change(stateRef.current);
    setState(stateRef.current);
  }, []);

  const note = useCallback((text: string) => {
    setCopyNote(text);
    window.clearTimeout(copyNoteTimer.current);
    copyNoteTimer.current = window.setTimeout(() => setCopyNote(''), COPY_NOTE_MS);
  }, []);

  const actions = useRef({
    toggleGrid: () => update((current) => ({ ...current, grid: !current.grid })),
    // Also turns the grid on, so the change is visible.
    cycleGridStep: () => update((current) => ({ ...current, grid: true, gridStepIndex: cycleGridStep(current.gridStepIndex) })),
    toggleAuthoring: () => update((current) => ({ ...current, hud: !current.hud })),
    authoringOn: () => stateRef.current.hud,
    copyPlatform: () => {
      const cursor = snappedRef.current;
      if (!cursor) return;
      const snippet = platformSnippet(cursor);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(snippet).then(() => note('Copied platform JSON'), () => note('Clipboard blocked — see console'));
      } else {
        note('Clipboard unavailable — see console');
      }
      console.info('[authoring] platform snippet:', snippet);
    },
    toggleCullDebug: () => {
      cullDebugRef.current = !cullDebugRef.current;
      setCullDebug(cullDebugRef.current);
    },
    cullDebug: () => cullDebugRef.current,
    /** Per frame: cursor -> world coordinates, the readout text, and the options handed to the renderer. */
    overlay: (frame: FrameState, canvas: HTMLCanvasElement, gpu: GpuInfo): AuthoringOverlay | null => {
      const current = stateRef.current;
      if (!current.grid && !current.hud) {
        snappedRef.current = null;
        return null;
      }
      const camera = frame.camera;
      const gridStep = GRID_STEPS[current.gridStepIndex];
      const view = viewSize(canvas.width, canvas.height);
      const mouse = mouseRef.current;
      const world = mouse ? screenToWorld(mouse.u, mouse.v, camera, view) : null;
      const snapped = world ? snapToGrid(world, gridStep) : null;
      snappedRef.current = snapped;
      const readout = readoutRef.current;
      if (current.hud && readout) {
        const f = (n: number) => n.toFixed(2);
        const text = [
          `AUTHORING  grid ${current.grid ? gridStep : 'off'}`,
          world ? `mouse  ${f(world.x)}, ${f(world.y)}` : 'mouse  (off canvas)',
          snapped ? `snap   ${f(snapped.x)}, ${f(snapped.y)}` : 'snap   -',
          `camera ${f(camera.x)}, ${f(camera.y)}`,
          `view   x ${f(camera.x - view.x / 2)}..${f(camera.x + view.x / 2)}  y ${f(camera.y - view.y / 2)}..${f(camera.y + view.y / 2)}`,
          formatGpuInfo(gpu),
        ].join('\n');
        if (readout.textContent !== text) readout.textContent = text;
      }
      return { grid: current.grid, gridStep, strongOutlines: current.hud, snapMarker: current.hud ? snapped : null };
    },
    // Track the cursor as a fraction of the canvas content box, so it stays correct however the canvas is stretched.
    onMouseMove: (e: MouseEvent<HTMLCanvasElement>) => {
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const u = (e.clientX - rect.left - canvas.clientLeft) / canvas.clientWidth;
      const v = (e.clientY - rect.top - canvas.clientTop) / canvas.clientHeight;
      mouseRef.current = u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { u, v } : null;
    },
    onMouseLeave: () => { mouseRef.current = null; },
  }).current;

  return { state, cullDebug, copyNote, readoutRef, actions };
};
