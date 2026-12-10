import { useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Action, Actions } from '../game/actions';
import type { TouchMode } from '../game/bindings';
import { TouchInput, actionFromAttribute } from '../game/touch';
import './TouchControls.css';

type Props = {
  actions: Actions;
  mode: TouchMode;
  /** A finger is a user gesture: browsers allow audio from it. */
  onGesture: () => void;
};

/** True on a device whose main pointer is a finger. */
const hasCoarsePointer = (): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

/**
 * `auto`: on a touch device from the start, elsewhere once a finger touches the page; a game key hides it again (a
 * keyboard is plugged in). `on` and `off` are the player's say.
 */
const useTouchControlsVisible = (mode: TouchMode): boolean => {
  const [touched, setTouched] = useState(hasCoarsePointer);
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => { if (e.pointerType === 'touch') setTouched(true); };
    const onKeyDown = (e: KeyboardEvent) => { if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) setTouched(false); };
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  return mode === 'on' || (mode === 'auto' && touched);
};

const actionUnder = (x: number, y: number): Action | null =>
  actionFromAttribute(document.elementFromPoint(x, y)?.closest('[data-action]')?.getAttribute('data-action'));

type ButtonSpec = { action: Action; label: string; glyph: string };

const MOVE: ButtonSpec[] = [
  { action: 'left', label: 'Move left', glyph: '◀' },
  { action: 'right', label: 'Move right', glyph: '▶' },
];
const ACT: ButtonSpec[] = [
  { action: 'swap', label: 'Switch dog', glyph: '⇄' },
  { action: 'ability', label: 'Ability', glyph: '⚡' },
  { action: 'jump', label: 'Jump', glyph: '▲' },
];
const MENU: ButtonSpec[] = [
  { action: 'restart', label: 'Restart level', glyph: '↺' },
  { action: 'pause', label: 'Pause', glyph: '❚❚' },
];

/**
 * On-screen buttons for touch: move on the left, jump / ability / switch dog on the right, pause and restart at the
 * top. Pointer Events, so any number of fingers work, and a thumb can slide from one button to the next. The buttons
 * only press and release actions (src/game/touch.ts); they are not focusable, so a game key never activates one.
 */
const TouchControls = ({ actions, mode, onGesture }: Props) => {
  const visible = useTouchControlsVisible(mode);
  const [held, setHeld] = useState<ReadonlySet<Action>>(new Set());
  const touch = useMemo(() => new TouchInput(actions, setHeld), [actions]);

  useEffect(() => {
    const letGo = () => { if (document.hidden) touch.releaseAll(); };
    document.addEventListener('visibilitychange', letGo);
    return () => {
      document.removeEventListener('visibilitychange', letGo);
      touch.releaseAll();
    };
  }, [touch]);
  // Hiding the pad (a key was pressed) must not leave a finger's hold behind.
  useEffect(() => { if (!visible) touch.releaseAll(); }, [visible, touch]);

  if (!visible) return null;

  const handlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      // Keeps the finger's moves and release coming here when it slides off the pad. Throws for a pointer that is
      // already gone; the press itself still counts.
      try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
      onGesture();
      touch.pointerDown(e.pointerId, actionUnder(e.clientX, e.clientY));
    },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => touch.pointerMove(e.pointerId, actionUnder(e.clientX, e.clientY)),
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => touch.pointerUp(e.pointerId),
    onPointerCancel: (e: ReactPointerEvent<HTMLDivElement>) => touch.pointerUp(e.pointerId),
    onLostPointerCapture: (e: ReactPointerEvent<HTMLDivElement>) => touch.pointerUp(e.pointerId),
    onContextMenu: (e: { preventDefault(): void }) => e.preventDefault(),
  };

  const button = ({ action, label, glyph }: ButtonSpec) => (
    <div
      key={action}
      role="button"
      aria-label={label}
      aria-pressed={held.has(action)}
      data-action={action}
      data-testid={`touch-${action}`}
      className={`touch-button touch-button--${action}`}
    >
      {glyph}
    </div>
  );

  return (
    <div className="touch-controls" data-testid="touch-controls">
      <div className="touch-cluster touch-cluster--menu" {...handlers}>{MENU.map(button)}</div>
      <div className="touch-cluster touch-cluster--move" {...handlers}>{MOVE.map(button)}</div>
      <div className="touch-cluster touch-cluster--act" {...handlers}>{ACT.map(button)}</div>
    </div>
  );
};

export default TouchControls;
