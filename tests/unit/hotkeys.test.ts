import { describe, expect, it } from 'vitest';
import { dispatchHotkey, HOTKEYS, isFormControl, type HotkeyActions, type HotkeyEvent } from '../../src/game/hotkeys';

const press = (code: string, extra: Partial<HotkeyEvent> = {}): HotkeyEvent => ({
  code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: null, ...extra,
});

const recorder = (state: { authoring?: boolean } = {}) => {
  const calls: string[] = [];
  const record = (name: string) => () => { calls.push(name); };
  const actions: HotkeyActions = {
    selectLevel: (index) => { calls.push(`selectLevel ${index}`); },
    toggleGrid: record('toggleGrid'),
    cycleGridStep: record('cycleGridStep'),
    toggleAuthoring: record('toggleAuthoring'),
    copyPlatform: record('copyPlatform'),
    toggleCullDebug: record('toggleCullDebug'),
    authoringOn: () => state.authoring ?? false,
  };
  return { calls, actions };
};

const select = { tagName: 'SELECT' };

describe('hotkeys', () => {
  it('maps each key to its action', () => {
    const { calls, actions } = recorder({ authoring: true });
    for (const code of ['KeyG', 'KeyH', 'KeyP', 'KeyK', 'Digit1', 'Digit9']) dispatchHotkey(press(code), actions);
    dispatchHotkey(press('KeyG', { shiftKey: true }), actions);
    expect(calls).toEqual(['toggleGrid', 'toggleAuthoring', 'copyPlatform', 'toggleCullDebug', 'selectLevel 0', 'selectLevel 8', 'cycleGridStep']);
  });

  it('ignores Ctrl/Meta/Alt and auto-repeat on the plain hotkeys', () => {
    const { calls, actions } = recorder();
    expect(dispatchHotkey(press('Digit1', { altKey: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('Digit1', { metaKey: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('Digit1', { repeat: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('KeyG', { ctrlKey: true }), actions)).toBe(false);
    expect(dispatchHotkey(press('Digit2', { shiftKey: true }), actions)).toBe(true);
    expect(calls).toEqual(['selectLevel 1']);
  });

  it('leaves the authoring keys to a focused form control, but not the digits', () => {
    const { calls, actions } = recorder({ authoring: true });
    for (const code of ['KeyG', 'KeyH', 'KeyP', 'KeyK']) expect(dispatchHotkey(press(code, { target: select }), actions)).toBe(false);
    expect(dispatchHotkey(press('Digit2', { target: select }), actions)).toBe(true);
    expect(calls).toEqual(['selectLevel 1']);
  });

  it('copies a platform only in authoring mode', () => {
    const { calls, actions } = recorder({ authoring: false });
    dispatchHotkey(press('KeyP'), actions);
    expect(calls).toEqual([]);
  });

  it('does not own the game keys: pause, restart, switch dog and the held keys are actions, not hotkeys', () => {
    const { calls, actions } = recorder();
    for (const code of ['Escape', 'KeyR', 'KeyC', 'KeyE', 'Space', 'ArrowLeft']) expect(dispatchHotkey(press(code), actions)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('has Digit0 and other keys unbound, and at most one entry per key and Shift state', () => {
    const { actions } = recorder();
    expect(dispatchHotkey(press('Digit0'), actions)).toBe(false);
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
