import { describe, expect, it, vi } from 'vitest';
import { Actions } from '../../src/game/actions';
import { defaultBindings, type KeyBindings } from '../../src/game/bindings';
import { INPUT_BIT } from '../../src/game/replay';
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

const key = (code: string, extra: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; repeat: boolean; target: unknown }> = {}) => ({
  code, ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: null, preventDefault: vi.fn(), ...extra,
});

const setup = (keyboard: KeyBindings = defaultBindings().keyboard) => {
  const win = new FakeTarget();
  const doc = new FakeTarget();
  const actions = new Actions();
  const input = new KeyboardInput(actions, () => keyboard, win as unknown as Window, doc as unknown as Document);
  const shell: string[] = [];
  actions.onShellAction((action) => shell.push(action));
  /** The keys the next tick would see, without consuming a latched press. */
  const held = () => ({
    left: actions.isHeld('left'), right: actions.isHeld('right'), jump: actions.isHeld('jump'), ability: actions.isHeld('ability'), swap: actions.isHeld('swap'),
  });
  return { win, doc, actions, input, shell, held };
};

describe('KeyboardInput — held keys', () => {
  it('holds the actions its keys are bound to while they are down', () => {
    const { win, held } = setup();
    expect(held()).toEqual({ left: false, right: false, jump: false, ability: false, swap: false });
    win.fire('keydown', key('ArrowLeft'));
    win.fire('keydown', key('Space'));
    win.fire('keydown', key('KeyE'));
    win.fire('keydown', key('KeyC'));
    expect(held()).toEqual({ left: true, right: false, jump: true, ability: true, swap: true });
    win.fire('keyup', key('ArrowLeft'));
    win.fire('keyup', key('Space'));
    expect(held()).toEqual({ left: false, right: false, jump: false, ability: true, swap: true });
  });

  it('does not swap on a browser shortcut (Meta+C is a copy), and a swap key held through auto-repeat is one press', () => {
    const { win, actions, held } = setup();
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      win.fire('keydown', key('KeyC', modifiers));
      expect(held().swap).toBe(false);
      win.fire('keyup', key('KeyC', modifiers));
    }
    expect(actions.poll()).toBe(0);

    win.fire('keydown', key('KeyC'));
    win.fire('keydown', key('KeyC', { repeat: true }));
    expect(actions.poll() & INPUT_BIT.swap).toBe(INPUT_BIT.swap);
    win.fire('keyup', key('KeyC'));
    expect(actions.poll()).toBe(0);
  });

  it('reports pause and restart to the shell, once per press (not for auto-repeat)', () => {
    const { win, shell } = setup();
    win.fire('keydown', key('Escape'));
    win.fire('keydown', key('Escape', { repeat: true }));
    win.fire('keyup', key('Escape'));
    win.fire('keydown', key('KeyR'));
    win.fire('keydown', key('KeyR', { repeat: true }));
    expect(shell).toEqual(['pause', 'restart']);
  });

  it('leaves Ctrl+R to the browser, and Escape in a focused dropdown to the dropdown', () => {
    const { win, shell } = setup();
    win.fire('keydown', key('KeyR', { ctrlKey: true }));
    win.fire('keydown', key('Escape', { target: { tagName: 'SELECT' } }));
    expect(shell).toEqual([]);
    win.fire('keydown', key('KeyR', { target: { tagName: 'SELECT' } }));
    expect(shell).toEqual(['restart']);
  });

  it('follows a rebind at once', () => {
    const keyboard = defaultBindings().keyboard;
    const { win, held } = setup(keyboard);
    keyboard.jump = ['KeyZ'];
    win.fire('keydown', key('Space'));
    expect(held().jump).toBe(false);
    win.fire('keydown', key('KeyZ'));
    expect(held().jump).toBe(true);
  });

  it('keeps an action held while any of its keys is down (two keys, one action)', () => {
    const keyboard = { ...defaultBindings().keyboard, jump: ['Space', 'KeyW'] };
    const { win, held } = setup(keyboard);
    win.fire('keydown', key('Space'));
    win.fire('keydown', key('KeyW'));
    win.fire('keyup', key('Space'));
    expect(held().jump).toBe(true);
    win.fire('keyup', key('KeyW'));
    expect(held().jump).toBe(false);
  });

  it('latches a tap shorter than a tick: down and up between two polls still plays one tick of it', () => {
    const { win, actions } = setup();
    win.fire('keydown', key('Space'));
    win.fire('keyup', key('Space'));
    expect(actions.poll() & INPUT_BIT.jump).toBe(INPUT_BIT.jump);
    expect(actions.poll() & INPUT_BIT.jump).toBe(0);
  });

  it('forgets held keys when the window loses focus (alt-tab: the keyup never arrives)', () => {
    const { win, held } = setup();
    win.fire('keydown', key('ArrowRight'));
    win.fire('keydown', key('Space'));
    win.fire('blur');
    expect(held()).toEqual({ left: false, right: false, jump: false, ability: false, swap: false });
  });

  it('forgets held keys when the tab is hidden, but not when it becomes visible again', () => {
    const { win, doc, held } = setup();
    win.fire('keydown', key('ArrowRight'));
    doc.hidden = false;
    doc.fire('visibilitychange');
    expect(held().right).toBe(true);
    doc.hidden = true;
    doc.fire('visibilitychange');
    expect(held().right).toBe(false);
  });

  it('does not let go of what another device holds when the window loses focus', () => {
    const { win, actions, held } = setup();
    actions.press('jump', 'pad0:jump:0');
    win.fire('keydown', key('Space'));
    win.fire('blur');
    expect(held().jump).toBe(true);
  });

  it('takes presses again after a reset', () => {
    const { win, held } = setup();
    win.fire('keydown', key('ArrowLeft'));
    win.fire('blur');
    win.fire('keydown', key('ArrowLeft'));
    expect(held().left).toBe(true);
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

  it('cancels a rebound held key too, and the keys of the character and ability actions', () => {
    const keyboard = { ...defaultBindings().keyboard, jump: ['Enter'] };
    const { win } = setup(keyboard);
    for (const code of ['Enter', 'KeyE', 'KeyC']) {
      const e = key(code);
      win.fire('keydown', e);
      expect(e.preventDefault, code).toHaveBeenCalledOnce();
    }
  });

  it('leaves other keys alone: pause and restart keep their default action', () => {
    const { win } = setup();
    for (const code of ['KeyR', 'Tab', 'Enter', 'Escape', 'Digit1']) {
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
