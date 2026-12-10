import { describe, expect, it } from 'vitest';
import { ACTIONS, Actions, isAction, isShellAction } from '../../src/game/actions';
import { INPUT_BIT } from '../../src/game/replay';

describe('Actions — held and latched', () => {
  it('polls the keys of the actions held now', () => {
    const actions = new Actions();
    expect(actions.poll()).toBe(0);
    actions.press('right', 'kb:ArrowRight');
    actions.press('jump', 'kb:Space');
    expect(actions.poll()).toBe(INPUT_BIT.right | INPUT_BIT.jump);
    expect(actions.poll()).toBe(INPUT_BIT.right | INPUT_BIT.jump); // still held on the next tick
    actions.release('jump', 'kb:Space');
    expect(actions.poll()).toBe(INPUT_BIT.right);
  });

  it('plays a tap that began and ended between two ticks as exactly one tick of down', () => {
    const actions = new Actions();
    actions.press('jump', 'touch:1');
    actions.release('jump', 'touch:1');
    expect(actions.isHeld('jump')).toBe(false);
    expect(actions.poll()).toBe(INPUT_BIT.jump);
    expect(actions.poll()).toBe(0);
  });

  it('latches every sim action, character switch included', () => {
    const actions = new Actions();
    for (const action of ['left', 'right', 'jump', 'ability', 'swap'] as const) {
      actions.press(action, 's');
      actions.release(action, 's');
    }
    expect(actions.poll()).toBe(31);
    expect(actions.poll()).toBe(0);
  });

  it('a held key does not latch again on auto-repeat or on a repeated poll of the same source', () => {
    const actions = new Actions();
    actions.press('ability', 'pad0:ability:2');
    expect(actions.poll()).toBe(INPUT_BIT.ability);
    actions.press('ability', 'pad0:ability:2'); // the pad is still down at the next frame's poll
    actions.release('ability', 'pad0:ability:2');
    expect(actions.poll()).toBe(0);
  });

  it('keeps an action down until the last source lets go', () => {
    const actions = new Actions();
    actions.press('jump', 'kb:Space');
    actions.press('jump', 'pad0:jump:0');
    actions.release('jump', 'kb:Space');
    expect(actions.isHeld('jump')).toBe(true);
    expect(actions.poll() & INPUT_BIT.jump).toBeTruthy();
    actions.release('jump', 'pad0:jump:0');
    expect(actions.isHeld('jump')).toBe(false);
  });

  it('discard drops latched presses and leaves held ones', () => {
    const actions = new Actions();
    actions.press('swap', 'kb:KeyC');
    actions.release('swap', 'kb:KeyC');
    actions.press('left', 'kb:ArrowLeft');
    actions.discard();
    expect(actions.poll()).toBe(INPUT_BIT.left);
  });

  it('releases by source prefix, and everything', () => {
    const actions = new Actions();
    actions.press('left', 'kb:ArrowLeft');
    actions.press('jump', 'kb:Space');
    actions.press('right', 'touch:4');
    actions.releaseSources('kb:');
    expect(actions.isHeld('left')).toBe(false);
    expect(actions.isHeld('jump')).toBe(false);
    expect(actions.isHeld('right')).toBe(true);
    actions.releaseAll();
    expect(ACTIONS.some((action) => actions.isHeld(action))).toBe(false);
  });
});

describe('Actions — shell actions', () => {
  it('announces pause and restart on a fresh press, never on a repeat, and never as a tick input', () => {
    const actions = new Actions();
    const heard: string[] = [];
    const stop = actions.onShellAction((action) => heard.push(action));
    actions.press('pause', 'kb:Escape');
    actions.press('pause', 'kb:Escape');
    actions.release('pause', 'kb:Escape');
    actions.press('pause', 'pad0:pause:9');
    actions.press('restart', 'touch:2');
    expect(heard).toEqual(['pause', 'pause', 'restart']);
    expect(actions.poll()).toBe(0);
    stop();
    actions.release('restart', 'touch:2');
    actions.press('restart', 'touch:2');
    expect(heard).toHaveLength(3);
  });

  it('knows which actions are which', () => {
    expect(ACTIONS).toEqual(['left', 'right', 'jump', 'ability', 'swap', 'restart', 'pause']);
    expect(isShellAction('pause')).toBe(true);
    expect(isShellAction('swap')).toBe(false);
    expect(isAction('jump')).toBe(true);
    expect(isAction('fly')).toBe(false);
    expect(isAction(null)).toBe(false);
  });
});

describe('Actions — suspend (rebinding)', () => {
  it('ignores presses and lets go of what was held while suspended', () => {
    const actions = new Actions();
    const heard: string[] = [];
    actions.onShellAction((action) => heard.push(action));
    actions.press('right', 'kb:ArrowRight');
    actions.press('jump', 'kb:Space');
    actions.release('jump', 'kb:Space');
    actions.suspend(true);
    expect(actions.isSuspended).toBe(true);
    expect(actions.poll()).toBe(0);
    actions.press('left', 'kb:ArrowLeft');
    actions.press('pause', 'kb:Escape');
    expect(actions.isHeld('left')).toBe(false);
    expect(heard).toEqual([]);
    actions.suspend(false);
    actions.press('left', 'kb:ArrowLeft');
    expect(actions.poll()).toBe(INPUT_BIT.left);
  });
});
