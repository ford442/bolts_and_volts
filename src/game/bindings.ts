import { ACTIONS, type Action } from './actions';
import type { ProgressStorage } from './session';

/**
 * Which keys and gamepad buttons do what, and the touch-controls setting. Defaults, validation and the edit rules are
 * pure (storage is passed in), so they are unit-tested without a browser; the rebinding screen only calls them.
 */

export type KeyBindings = Record<Action, string[]>;
export type PadBindings = Record<Action, number[]>;
/** `auto`: shown on a touch device, or once a finger touches the game; hidden again by a game key. */
export type TouchMode = 'auto' | 'on' | 'off';
export const TOUCH_MODES: readonly TouchMode[] = ['auto', 'on', 'off'];

/** Smooth motion between ticks on a display faster than 60 Hz (src/game/interpolation.ts). */
export type MotionMode = 'auto' | 'off';
export const MOTION_MODES: readonly MotionMode[] = ['auto', 'off'];

export type Bindings = { keyboard: KeyBindings; gamepad: PadBindings; touch: TouchMode; motion: MotionMode };

/** Most keys (or buttons) one action may have. */
export const MAX_BINDINGS_PER_ACTION = 2;

export const defaultBindings = (): Bindings => ({
  keyboard: {
    left: ['ArrowLeft'],
    right: ['ArrowRight'],
    jump: ['Space'],
    ability: ['KeyE'],
    swap: ['KeyC'],
    restart: ['KeyR'],
    pause: ['Escape'],
  },
  // The standard mapping: 0 A, 1 B, 2 X, 3 Y, 8 Back, 9 Start, 14 / 15 D-pad left / right. The left stick steers too.
  gamepad: {
    left: [14],
    right: [15],
    jump: [0],
    ability: [2],
    swap: [3],
    restart: [8],
    pause: [9],
  },
  touch: 'auto',
  motion: 'auto',
});

// Keys that cannot be bound: the fixed hotkeys (map select, authoring), modifiers and keys the browser or the page needs.
const FIXED_HOTKEY_CODES = ['KeyG', 'KeyH', 'KeyP', 'KeyK', ...Array.from({ length: 9 }, (_, i) => `Digit${i + 1}`)];
const MODIFIER_CODES = ['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight', 'CapsLock', 'ContextMenu'];
export const RESERVED_KEY_CODES: ReadonlySet<string> = new Set([
  ...FIXED_HOTKEY_CODES,
  ...MODIFIER_CODES,
  'Tab',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
]);

/** A KeyboardEvent.code that can be bound: something the keyboard reports, and not reserved. */
export const isBindableKey = (code: unknown): code is string =>
  typeof code === 'string' && /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(code) && !RESERVED_KEY_CODES.has(code);

export const isBindableButton = (button: unknown): button is number =>
  typeof button === 'number' && Number.isInteger(button) && button >= 0 && button < 32;

const readList = <T>(value: unknown, valid: (item: unknown) => item is T): T[] | null => {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const item of value) if (valid(item) && !out.includes(item)) out.push(item);
  return out.slice(0, MAX_BINDINGS_PER_ACTION);
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Keep one owner per key: the first action in `ACTIONS` order that lists it. */
const dedupe = <T>(table: Record<Action, T[]>): void => {
  const seen = new Set<T>();
  for (const action of ACTIONS) {
    table[action] = table[action].filter((item) => {
      if (seen.has(item)) return false;
      seen.add(item);
      return true;
    });
  }
};

/** Anything unreadable falls back to the defaults for that action; nothing throws. */
export const parseBindings = (raw: string | null): Bindings => {
  const bindings = defaultBindings();
  if (!raw) return bindings;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return bindings;
  }
  if (!isRecord(data)) return bindings;
  if (isRecord(data.keyboard)) {
    for (const action of ACTIONS) {
      const list = readList(data.keyboard[action], isBindableKey);
      if (list) bindings.keyboard[action] = list;
    }
  }
  if (isRecord(data.gamepad)) {
    for (const action of ACTIONS) {
      const list = readList(data.gamepad[action], isBindableButton);
      if (list) bindings.gamepad[action] = list;
    }
  }
  const touch = TOUCH_MODES.find((mode) => mode === data.touch);
  if (touch) bindings.touch = touch;
  const motion = MOTION_MODES.find((mode) => mode === data.motion);
  if (motion) bindings.motion = motion;
  dedupe(bindings.keyboard);
  dedupe(bindings.gamepad);
  // Pause is the way back to the menus: it always keeps a key.
  if (bindings.keyboard.pause.length === 0) bindings.keyboard.pause = defaultBindings().keyboard.pause;
  return bindings;
};

export const BINDINGS_KEY = 'bolts-and-volts:controls:v1';

export const loadBindings = (storage: ProgressStorage | null): Bindings => {
  try {
    return parseBindings(storage?.getItem(BINDINGS_KEY) ?? null);
  } catch {
    return defaultBindings();
  }
};

export const saveBindings = (storage: ProgressStorage | null, bindings: Bindings): boolean => {
  try {
    storage?.setItem(BINDINGS_KEY, JSON.stringify(bindings));
    return storage !== null;
  } catch {
    return false;
  }
};

// --- Editing -------------------------------------------------------------------------------------------------

export type EditResult = { ok: true; bindings: Bindings; movedFrom?: Action } | { ok: false; error: string };

type Device = 'keyboard' | 'gamepad';

const withTable = <T extends string | number>(bindings: Bindings, device: Device, table: Record<Action, T[]>): Bindings =>
  ({ ...bindings, [device]: table });

/**
 * Bind `input` (a key code or a button index) to `action`. With `replace`, it takes the place of that entry of the
 * action's list (a slot's "change"), otherwise it is added (refused when the action is full). An input another action
 * already uses moves to this one (`movedFrom` says which), except the keyboard's last `pause` key.
 */
const bind = <T extends string | number>(
  bindings: Bindings, device: Device, table: Record<Action, T[]>, action: Action, input: T, replace: T | undefined,
  labelOf: (input: T) => string,
): EditResult => {
  const current = table[action];
  if (current.includes(input) && input !== replace) return { ok: false, error: `${labelOf(input)} is already bound to this action.` };
  if (replace === undefined && current.length >= MAX_BINDINGS_PER_ACTION) {
    return { ok: false, error: `This action already has ${MAX_BINDINGS_PER_ACTION} bindings: change or clear one first.` };
  }
  const next: Record<Action, T[]> = { ...table };
  let movedFrom: Action | undefined;
  for (const other of ACTIONS) {
    if (other === action || !next[other].includes(input)) continue;
    if (device === 'keyboard' && other === 'pause' && next[other].length === 1) {
      return { ok: false, error: `${labelOf(input)} is the only key that pauses the game.` };
    }
    next[other] = next[other].filter((item) => item !== input);
    movedFrom = other;
  }
  next[action] = replace === undefined ? [...current, input] : current.map((item) => (item === replace ? input : item));
  return { ok: true, bindings: withTable(bindings, device, next), ...(movedFrom ? { movedFrom } : {}) };
};

export const bindKey = (bindings: Bindings, action: Action, code: string, replace?: string): EditResult => {
  if (!isBindableKey(code)) return { ok: false, error: `${keyLabel(code)} cannot be used here (it is a fixed hotkey, a modifier or a browser key).` };
  return bind(bindings, 'keyboard', bindings.keyboard, action, code, replace, keyLabel);
};

export const bindButton = (bindings: Bindings, action: Action, button: number, replace?: number): EditResult => {
  if (!isBindableButton(button)) return { ok: false, error: 'That button cannot be used.' };
  return bind(bindings, 'gamepad', bindings.gamepad, action, button, replace, padLabel);
};

/** Remove one entry. The keyboard keeps at least one key for `pause`. */
export const unbind = (bindings: Bindings, device: Device, action: Action, input: string | number): EditResult => {
  if (device === 'keyboard') {
    if (action === 'pause' && bindings.keyboard.pause.length <= 1) return { ok: false, error: 'Pause keeps at least one key.' };
    const next = { ...bindings.keyboard, [action]: bindings.keyboard[action].filter((code) => code !== input) };
    return { ok: true, bindings: { ...bindings, keyboard: next } };
  }
  const next = { ...bindings.gamepad, [action]: bindings.gamepad[action].filter((button) => button !== input) };
  return { ok: true, bindings: { ...bindings, gamepad: next } };
};

export const resetDevice = (bindings: Bindings, device: Device): Bindings => ({ ...bindings, [device]: defaultBindings()[device] });

export const withTouchMode = (bindings: Bindings, touch: TouchMode): Bindings => ({ ...bindings, touch });

export const withMotionMode = (bindings: Bindings, motion: MotionMode): Bindings => ({ ...bindings, motion });

/** The actions a key is bound to (normally one). */
export const actionsForKey = (keyboard: KeyBindings, code: string): Action[] => ACTIONS.filter((action) => keyboard[action].includes(code));

// --- Names ---------------------------------------------------------------------------------------------------

const KEY_NAMES: Record<string, string> = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: 'Space', Escape: 'Esc', Enter: 'Enter', NumpadEnter: 'Num Enter',
  Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'Page Up', PageDown: 'Page Down',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Backquote: '`', Backslash: '\\',
  Comma: ',', Period: '.', Slash: '/',
};

export const keyLabel = (code: string): string => {
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  const numpad = /^Numpad(\w+)$/.exec(code);
  if (numpad) return `Num ${numpad[1]}`;
  return code;
};

const PAD_NAMES = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'L3', 'R3', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →', 'Home'];
export const padLabel = (button: number): string => PAD_NAMES[button] ?? `Button ${button}`;

export const ACTION_LABELS: Record<Action, string> = {
  left: 'Move left',
  right: 'Move right',
  jump: 'Jump',
  ability: 'Ability',
  swap: 'Switch dog',
  restart: 'Restart level',
  pause: 'Pause',
};
