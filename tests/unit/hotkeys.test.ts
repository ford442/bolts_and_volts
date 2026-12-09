import { describe, expect, it } from 'vitest';
import { dispatchHotkey, HOTKEYS, isFormControl, type HotkeyActions, type HotkeyEvent } from '../../src/game/hotkeys';

const press = (code: string, extra: Partial<HotkeyEvent> = {}): HotkeyEvent => ({
  code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: null, ...extra,
});

const recorder = (state: { paused?: boolean; authoring?: boolean } = {}) => {
  const calls: string[] = [];
  const record = (name: string) => () => { calls.push(name); };
  const actions: HotkeyActions = {
    restart: record('restart'),
    switchCharacter: record('switchCharacter'),
    togglePause: record('togglePause'),
    selectLevel: (index) => { calls.push(`selectLevel ${index}`); },
    toggleGrid: record('toggleGrid'),
    cycleGridStep: record('cycleGridStep'),
    toggleAuthoring: record('toggleAuthoring'),
    copyPlatform: record('copyPlatform'),
    toggleCullDebug: record('toggleCullDebug'),
    isPaused: () => state.paused ?? false,
    authoringOn: () => state.authoring ?? false,
  };
  return { calls, actions };
};

const select = { tagName: 'SELECT' };

describe('hotkeys', () => {
  it('maps each key to its action', () => {
    const { calls, actions } = recorder({ authoring: true });
    for (const code of ['Escape', 'KeyR', 'KeyC', 'KeyG', 'KeyH', 'KeyP', 'KeyK', 'Digit1', 'Digit9']) dispatchHotkey(press(code), actions);
    dispatchHotkey(press('KeyG', { shiftKey: true }), actions);
    expect(calls).toEqual([
      'togglePause', 'restart', 'switchCharacter', 'toggleGrid', 'toggleAuthoring', 'copyPlatform', 'toggleCullDebug',
      'selectLevel 0', 'selectLevel 8', 'cycleGridStep',
    ]);
  });

  it('ignores Ctrl/Meta/Alt and auto-repeat on the plain hotkeys, and auto-repeat on Escape', () => {
    const { calls, actions } = recorder();
    expect(dispatchHotkey(press('KeyR', { ctrlKey: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('Digit1', { altKey: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('KeyC', { metaKey: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('KeyR', { repeat: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('Escape', { repeat: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('Escape', { ctrlKey: true }), actions)).toBe(true);
    expect(dispatchHotkey(press('KeyR', { shiftKey: true }), actions)).toBe(true);
    expect(calls).toEqual(['togglePause', 'restart']);
  });

  it('leaves Escape and the authoring keys to a focused form control, but not R, C or the digits', () => {
    const { calls, actions } = recorder({ authoring: true });
    for (const code of ['Escape', 'KeyG', 'KeyH', 'KeyP', 'KeyK']) expect(dispatchHotkey(press(code, { target: select }), actions)).toBe(false);
    for (const code of ['KeyR', 'KeyC', 'Digit2']) expect(dispatchHotkey(press(code, { target: select }), actions)).toBe(true);
    expect(calls).toEqual(['restart', 'switchCharacter', 'selectLevel 1']);
  });

  it('does not switch the dog while paused, and copies a platform only in authoring mode', () => {
    const { calls, actions } = recorder({ paused: true, authoring: false });
    dispatchHotkey(press('KeyC'), actions);
    dispatchHotkey(press('KeyP'), actions);
    expect(calls).toEqual([]);
  });

  it('has Digit0 and other keys unbound, and at most one entry per key and Shift state', () => {
    const { actions } = recorder();
    expect(dispatchHotkey(press('Digit0'), actions)).toBe(false);
    expect(dispatchHotkey(press('KeyE'), actions)).toBe(false); // the ability key is held input, not a hotkey
    const keys = HOTKEYS.map((h) => `${h.code}:${h.shift ?? '*'}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('recognises form controls by tag', () => {
    expect(isFormControl({ tagName: 'INPUT' })).toBe(true);
    expect(isFormControl({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isFormControl({ tagName: 'CANVAS' })).toBe(false);
    expect(isFormControl(null)).toBe(false);
  });
});
