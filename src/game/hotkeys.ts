import { isFormControl, isPlainPress } from './input';

/**
 * The shell's fixed one-shot hotkeys, as one table: map select and the authoring tools. The game's own keys (move,
 * jump, ability, switch dog, restart, pause) are actions, rebindable, from any device: see actions.ts and
 * bindings.ts. Pure, so the table is unit-tested without a DOM (tests/unit/hotkeys.test.ts).
 */

export type HotkeyActions = {
  /** Zero-based manifest index; out of range does nothing. */
  selectLevel(index: number): void;
  toggleGrid(): void;
  cycleGridStep(): void;
  toggleAuthoring(): void;
  copyPlatform(): void;
  toggleCullDebug(): void;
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
   * `plain`: no Ctrl/Meta/Alt and no auto-repeat (Alt+1 stays the browser's tab switch, a held key acts once).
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
  { code: 'KeyG', shift: false, press: 'plain', inFormControls: false, run: (a) => a.toggleGrid() },
  // Shift+G cycles the grid spacing (and shows the grid, so the change is visible).
  { code: 'KeyG', shift: true, press: 'plain', inFormControls: false, run: (a) => a.cycleGridStep() },
  { code: 'KeyH', press: 'plain', inFormControls: false, run: (a) => a.toggleAuthoring() },
  { code: 'KeyP', press: 'plain', inFormControls: false, run: (a) => { if (a.authoringOn()) a.copyPlatform(); } },
  { code: 'KeyK', press: 'plain', inFormControls: false, run: (a) => a.toggleCullDebug() },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit),
];

export { isFormControl };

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
