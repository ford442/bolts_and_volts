import { isPlainPress } from './input';

/**
 * The shell's one-shot hotkeys, as one table. Held movement keys (arrows, Space, E) are not here: `KeyboardInput`
 * reads them for the simulation. Pure, so the table is unit-tested without a DOM (tests/unit/hotkeys.test.ts).
 */

export type HotkeyActions = {
  /** Reload the level from its spawn, forgetting the saved checkpoint. */
  restart(): void;
  switchCharacter(): void;
  togglePause(): void;
  /** Zero-based manifest index; out of range does nothing. */
  selectLevel(index: number): void;
  toggleGrid(): void;
  cycleGridStep(): void;
  toggleAuthoring(): void;
  copyPlatform(): void;
  toggleCullDebug(): void;
  isPaused(): boolean;
  authoringOn(): boolean;
};

export type HotkeyEvent = {
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  target: unknown;
};

export type Hotkey = {
  code: string;
  /** Undefined: with or without Shift. */
  shift?: boolean;
  /**
   * `plain`: no Ctrl/Meta/Alt and no auto-repeat (Ctrl+R stays the browser's reload, a held R restarts once).
   * `no-repeat`: any modifiers, but not auto-repeat.
   */
  press: 'plain' | 'no-repeat';
  /** False: ignored while a form control (the level select, the volume slider) has focus. */
  inFormControls: boolean;
  run(actions: HotkeyActions): void;
};

const digit = (n: number): Hotkey => ({
  code: `Digit${n}`,
  press: 'plain',
  inFormControls: true,
  run: (a) => a.selectLevel(n - 1),
});

export const HOTKEYS: readonly Hotkey[] = [
  // Pause / resume (on the complete screen only a level load ends the pause). Not in a focused select, where Escape
  // closes its list.
  { code: 'Escape', press: 'no-repeat', inFormControls: false, run: (a) => a.togglePause() },
  { code: 'KeyR', press: 'plain', inFormControls: true, run: (a) => a.restart() },
  // Not while paused: it acts on the simulation directly rather than through the (stopped) input step.
  { code: 'KeyC', press: 'plain', inFormControls: true, run: (a) => { if (!a.isPaused()) a.switchCharacter(); } },
  { code: 'KeyG', shift: false, press: 'plain', inFormControls: false, run: (a) => a.toggleGrid() },
  // Shift+G cycles the grid spacing (and shows the grid, so the change is visible).
  { code: 'KeyG', shift: true, press: 'plain', inFormControls: false, run: (a) => a.cycleGridStep() },
  { code: 'KeyH', press: 'plain', inFormControls: false, run: (a) => a.toggleAuthoring() },
  { code: 'KeyP', press: 'plain', inFormControls: false, run: (a) => { if (a.authoringOn()) a.copyPlatform(); } },
  { code: 'KeyK', press: 'plain', inFormControls: false, run: (a) => a.toggleCullDebug() },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit),
];

const FORM_CONTROL_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
export const isFormControl = (target: unknown): boolean =>
  typeof target === 'object' && target !== null && FORM_CONTROL_TAGS.has(String((target as { tagName?: unknown }).tagName));

/** The table entry for `event`, if any. */
export const findHotkey = (event: HotkeyEvent, table: readonly Hotkey[] = HOTKEYS): Hotkey | undefined => {
  const inFormControl = isFormControl(event.target);
  return table.find((hotkey) =>
    hotkey.code === event.code
    && (hotkey.shift === undefined || hotkey.shift === event.shiftKey)
    && (hotkey.press === 'plain' ? isPlainPress(event) : !event.repeat)
    && (hotkey.inFormControls || !inFormControl));
};

/** Run the hotkey for `event`. Returns whether one ran. */
export const dispatchHotkey = (event: HotkeyEvent, actions: HotkeyActions, table: readonly Hotkey[] = HOTKEYS): boolean => {
  const hotkey = findHotkey(event, table);
  hotkey?.run(actions);
  return hotkey !== undefined;
};
