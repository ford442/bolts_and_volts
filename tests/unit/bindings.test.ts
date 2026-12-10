import { describe, expect, it } from 'vitest';
import { ACTIONS } from '../../src/game/actions';
import {
  BINDINGS_KEY, MAX_BINDINGS_PER_ACTION, actionsForKey, bindButton, bindKey, defaultBindings, isBindableButton, isBindableKey,
  keyLabel, loadBindings, padLabel, parseBindings, resetDevice, saveBindings, unbind, withTouchMode,
} from '../../src/game/bindings';

const memoryStorage = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
};

describe('defaults', () => {
  it('are the game as it always played: arrows, Space, E, C, R, Esc', () => {
    const { keyboard } = defaultBindings();
    expect(keyboard).toEqual({ left: ['ArrowLeft'], right: ['ArrowRight'], jump: ['Space'], ability: ['KeyE'], swap: ['KeyC'], restart: ['KeyR'], pause: ['Escape'] });
  });
  it('give every action a key and a button, and no key twice', () => {
    const { keyboard, gamepad } = defaultBindings();
    for (const action of ACTIONS) {
      expect(keyboard[action].length).toBeGreaterThan(0);
      expect(gamepad[action].length).toBeGreaterThan(0);
    }
    const keys = ACTIONS.flatMap((action) => keyboard[action]);
    const buttons = ACTIONS.flatMap((action) => gamepad[action]);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(buttons).size).toBe(buttons.length);
  });
  it('use no key the game reserves', () => {
    for (const action of ACTIONS) for (const code of defaultBindings().keyboard[action]) expect(isBindableKey(code), code).toBe(true);
  });
  it('returns a fresh object each time (edits never leak into the defaults)', () => {
    defaultBindings().keyboard.jump.push('KeyZ');
    expect(defaultBindings().keyboard.jump).toEqual(['Space']);
  });
});

describe('what can be bound', () => {
  it('refuses the fixed hotkeys, modifiers and browser keys', () => {
    for (const code of ['KeyG', 'KeyH', 'KeyP', 'KeyK', 'Digit1', 'Digit9', 'ShiftLeft', 'ControlRight', 'AltLeft', 'MetaLeft', 'Tab', 'F5', 'CapsLock']) {
      expect(isBindableKey(code), code).toBe(false);
    }
    for (const code of ['KeyA', 'Space', 'Enter', 'ArrowUp', 'Numpad4', 'Digit0']) expect(isBindableKey(code), code).toBe(true);
    expect(isBindableKey('')).toBe(false);
    expect(isBindableKey(5)).toBe(false);
    expect(isBindableKey('a b')).toBe(false);
  });
  it('takes standard buttons 0..31', () => {
    expect(isBindableButton(0)).toBe(true);
    expect(isBindableButton(16)).toBe(true);
    expect(isBindableButton(-1)).toBe(false);
    expect(isBindableButton(1.5)).toBe(false);
    expect(isBindableButton('2')).toBe(false);
  });
});

describe('editing keys', () => {
  it('adds a second key, replaces one, and clears one', () => {
    const base = defaultBindings();
    const added = bindKey(base, 'jump', 'KeyW');
    expect(added.ok && added.bindings.keyboard.jump).toEqual(['Space', 'KeyW']);
    if (!added.ok) throw new Error('unreachable');
    const replaced = bindKey(added.bindings, 'jump', 'KeyZ', 'Space');
    expect(replaced.ok && replaced.bindings.keyboard.jump).toEqual(['KeyZ', 'KeyW']);
    const cleared = unbind(added.bindings, 'keyboard', 'jump', 'Space');
    expect(cleared.ok && cleared.bindings.keyboard.jump).toEqual(['KeyW']);
    expect(base.keyboard.jump).toEqual(['Space']); // the argument is not changed
  });
  it('refuses a third key, a key the action has, and a reserved key, with a reason', () => {
    const full = bindKey(defaultBindings(), 'jump', 'KeyW');
    if (!full.ok) throw new Error('unreachable');
    expect(MAX_BINDINGS_PER_ACTION).toBe(2);
    expect(bindKey(full.bindings, 'jump', 'KeyZ')).toEqual({ ok: false, error: expect.stringMatching(/already has 2/) });
    expect(bindKey(defaultBindings(), 'jump', 'Space')).toEqual({ ok: false, error: expect.stringMatching(/already bound/) });
    expect(bindKey(defaultBindings(), 'jump', 'KeyG')).toEqual({ ok: false, error: expect.stringMatching(/cannot be used/) });
  });
  it('moves a key another action had, and says from where', () => {
    const result = bindKey(defaultBindings(), 'jump', 'KeyE');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.movedFrom).toBe('ability');
    expect(result.bindings.keyboard.jump).toEqual(['Space', 'KeyE']);
    expect(result.bindings.keyboard.ability).toEqual([]);
    expect(actionsForKey(result.bindings.keyboard, 'KeyE')).toEqual(['jump']);
  });
  it('never takes the last key that pauses, or removes it', () => {
    expect(bindKey(defaultBindings(), 'jump', 'Escape')).toEqual({ ok: false, error: expect.stringMatching(/only key that pauses/) });
    expect(unbind(defaultBindings(), 'keyboard', 'pause', 'Escape')).toEqual({ ok: false, error: expect.stringMatching(/at least one/) });
    const two = bindKey(defaultBindings(), 'pause', 'KeyQ');
    if (!two.ok) throw new Error('unreachable');
    expect(unbind(two.bindings, 'keyboard', 'pause', 'Escape').ok).toBe(true);
  });
});

describe('editing buttons', () => {
  it('binds, moves and clears like keys', () => {
    const moved = bindButton(defaultBindings(), 'jump', 2);
    expect(moved.ok && moved.movedFrom).toBe('ability');
    expect(moved.ok && moved.bindings.gamepad.jump).toEqual([0, 2]);
    expect(bindButton(defaultBindings(), 'jump', 99).ok).toBe(false);
    const cleared = unbind(defaultBindings(), 'gamepad', 'swap', 3);
    expect(cleared.ok && cleared.bindings.gamepad.swap).toEqual([]);
  });
});

describe('reset and touch mode', () => {
  it('resets one device and leaves the other', () => {
    const edited = bindKey(bindButton(defaultBindings(), 'jump', 1).ok ? (bindButton(defaultBindings(), 'jump', 1) as { bindings: ReturnType<typeof defaultBindings> }).bindings : defaultBindings(), 'jump', 'KeyW');
    if (!edited.ok) throw new Error('unreachable');
    const reset = resetDevice(edited.bindings, 'keyboard');
    expect(reset.keyboard).toEqual(defaultBindings().keyboard);
    expect(reset.gamepad.jump).toEqual([0, 1]);
  });
  it('sets the touch mode', () => {
    expect(withTouchMode(defaultBindings(), 'off').touch).toBe('off');
  });
});

describe('storage', () => {
  it('round-trips', () => {
    const storage = memoryStorage();
    const edited = bindKey(defaultBindings(), 'jump', 'KeyW');
    if (!edited.ok) throw new Error('unreachable');
    const bindings = withTouchMode(edited.bindings, 'on');
    expect(saveBindings(storage, bindings)).toBe(true);
    expect(storage.data.has(BINDINGS_KEY)).toBe(true);
    expect(loadBindings(storage)).toEqual(bindings);
  });
  it('falls back to the defaults for anything unreadable, per action', () => {
    expect(parseBindings(null)).toEqual(defaultBindings());
    expect(parseBindings('not json')).toEqual(defaultBindings());
    expect(parseBindings('[]')).toEqual(defaultBindings());
    const partial = parseBindings(JSON.stringify({ keyboard: { jump: ['KeyZ'], left: 'x', right: ['KeyG', 'KeyD'], pause: [] }, gamepad: { jump: [1, 99, 'a'] }, touch: 'sideways' }));
    expect(partial.keyboard.jump).toEqual(['KeyZ']);
    expect(partial.keyboard.left).toEqual(['ArrowLeft']);
    expect(partial.keyboard.right).toEqual(['KeyD']); // KeyG is a fixed hotkey
    expect(partial.keyboard.pause).toEqual(['Escape']); // pause always keeps a key
    expect(partial.gamepad.jump).toEqual([1]);
    expect(partial.touch).toBe('auto');
  });
  it('keeps one owner per key when the stored value lists it twice', () => {
    const parsed = parseBindings(JSON.stringify({ keyboard: { jump: ['KeyZ'], ability: ['KeyZ'] } }));
    expect(parsed.keyboard.jump).toEqual(['KeyZ']);
    expect(parsed.keyboard.ability).toEqual([]);
  });
  it('survives a store that throws or is missing', () => {
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); }, removeItem: () => undefined };
    expect(loadBindings(throwing)).toEqual(defaultBindings());
    expect(saveBindings(throwing, defaultBindings())).toBe(false);
    expect(loadBindings(null)).toEqual(defaultBindings());
    expect(saveBindings(null, defaultBindings())).toBe(false);
  });
});

describe('labels', () => {
  it('names keys and buttons for people', () => {
    expect(keyLabel('KeyE')).toBe('E');
    expect(keyLabel('Space')).toBe('Space');
    expect(keyLabel('ArrowLeft')).toBe('←');
    expect(keyLabel('Digit0')).toBe('0');
    expect(keyLabel('Numpad4')).toBe('Num 4');
    expect(keyLabel('IntlRo')).toBe('IntlRo');
    expect(padLabel(0)).toBe('A');
    expect(padLabel(9)).toBe('Start');
    expect(padLabel(20)).toBe('Button 20');
  });
});
