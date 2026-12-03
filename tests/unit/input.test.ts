import { describe, expect, it, vi } from 'vitest';
import { KeyboardInput, isPlainPress } from '../../src/game/input';

type Listener = (event: never) => void;

/** Just enough of a Window / Document to dispatch to: the handlers the class registers, by event name. */
class FakeTarget {
  hidden = false;
  private listeners = new Map<string, Set<Listener>>();
  addEventListener = vi.fn((type: string, listener: Listener) => {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  });
  removeEventListener = vi.fn((type: string, listener: Listener) => { this.listeners.get(type)?.delete(listener); });
  fire(type: string, event: object = {}) { this.listeners.get(type)?.forEach((listener) => listener(event as never)); }
  count(type: string) { return this.listeners.get(type)?.size ?? 0; }
}

const key = (code: string, modifiers: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
  code, ctrlKey: false, metaKey: false, altKey: false, target: null, preventDefault: vi.fn(), ...modifiers,
});

const setup = () => {
  const win = new FakeTarget();
  const doc = new FakeTarget();
  const input = new KeyboardInput(win as unknown as Window, doc as unknown as Document);
  return { win, doc, input };
};

describe('KeyboardInput — held keys', () => {
  it('reports the keys the simulation reads while they are down', () => {
    const { win, input } = setup();
    expect(input.snapshot()).toEqual({ left: false, right: false, jump: false, abilityKey: false });
    win.fire('keydown', key('ArrowLeft'));
    win.fire('keydown', key('Space'));
    win.fire('keydown', key('KeyE'));
    expect(input.snapshot()).toEqual({ left: true, right: false, jump: true, abilityKey: true });
    win.fire('keyup', key('ArrowLeft'));
    win.fire('keyup', key('Space'));
    expect(input.snapshot()).toEqual({ left: false, right: false, jump: false, abilityKey: true });
  });

  it('forgets held keys when the window loses focus (alt-tab: the keyup never arrives)', () => {
    const { win, input } = setup();
    win.fire('keydown', key('ArrowRight'));
    win.fire('keydown', key('Space'));
    win.fire('blur');
    expect(input.snapshot()).toEqual({ left: false, right: false, jump: false, abilityKey: false });
  });

  it('forgets held keys when the tab is hidden, but not when it becomes visible again', () => {
    const { win, doc, input } = setup();
    win.fire('keydown', key('ArrowRight'));
    doc.hidden = false;
    doc.fire('visibilitychange');
    expect(input.snapshot().right).toBe(true);
    doc.hidden = true;
    doc.fire('visibilitychange');
    expect(input.snapshot().right).toBe(false);
  });

  it('takes presses again after a reset', () => {
    const { win, input } = setup();
    win.fire('keydown', key('ArrowLeft'));
    win.fire('blur');
    win.fire('keydown', key('ArrowLeft'));
    expect(input.snapshot().left).toBe(true);
  });

  it('removes every listener on dispose', () => {
    const { win, doc, input } = setup();
    input.dispose();
    for (const type of ['keydown', 'keyup', 'blur']) expect(win.count(type)).toBe(0);
    expect(doc.count('visibilitychange')).toBe(0);
  });
});

describe('KeyboardInput — browser defaults', () => {
  it('cancels the default action of the game keys on both edges (Space re-presses a focused button, arrows drive a select)', () => {
    const { win } = setup();
    for (const code of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']) {
      const down = key(code);
      const up = key(code);
      win.fire('keydown', down);
      win.fire('keyup', up);
      expect(down.preventDefault, `${code} keydown`).toHaveBeenCalledOnce();
      expect(up.preventDefault, `${code} keyup`).toHaveBeenCalledOnce();
    }
  });

  it('leaves other keys alone', () => {
    const { win } = setup();
    for (const code of ['KeyE', 'KeyR', 'Tab', 'Enter', 'Escape', 'Digit1']) {
      const e = key(code);
      win.fire('keydown', e);
      expect(e.preventDefault, code).not.toHaveBeenCalled();
    }
  });

  it('leaves browser shortcuts alone (Alt+Left is Back)', () => {
    const { win } = setup();
    for (const modifiers of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      const e = key('ArrowLeft', modifiers);
      win.fire('keydown', e);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
  });
});

describe('isPlainPress', () => {
  const press = (over: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; repeat: boolean }> = {}) =>
    isPlainPress({ ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...over });

  it('accepts a bare press, and Shift is not a command modifier (Shift+G is a hotkey)', () => {
    expect(press()).toBe(true);
  });

  it('rejects Ctrl, Meta, Alt and auto-repeat', () => {
    expect(press({ ctrlKey: true })).toBe(false);
    expect(press({ metaKey: true })).toBe(false);
    expect(press({ altKey: true })).toBe(false);
    expect(press({ repeat: true })).toBe(false);
  });
});
