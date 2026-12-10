import { describe, expect, it } from 'vitest';
import { Actions } from '../../src/game/actions';
import { TouchInput, actionFromAttribute } from '../../src/game/touch';
import { INPUT_BIT } from '../../src/game/replay';

const setup = () => {
  const actions = new Actions();
  const changes: string[][] = [];
  const touch = new TouchInput(actions, (held) => changes.push([...held].sort()));
  return { actions, touch, changes };
};

describe('TouchInput', () => {
  it('holds a button while the finger is on it', () => {
    const { actions, touch } = setup();
    touch.pointerDown(1, 'right');
    expect(actions.poll()).toBe(INPUT_BIT.right);
    expect(actions.poll()).toBe(INPUT_BIT.right);
    touch.pointerUp(1);
    expect(actions.poll()).toBe(0);
  });

  it('a tap shorter than a tick still plays one tick', () => {
    const { actions, touch } = setup();
    touch.pointerDown(7, 'jump');
    touch.pointerUp(7);
    expect(actions.poll()).toBe(INPUT_BIT.jump);
    expect(actions.poll()).toBe(0);
  });

  it('slides from one button to another: the first lets go, the second is pressed', () => {
    const { actions, touch } = setup();
    touch.pointerDown(1, 'left');
    touch.pointerMove(1, 'right');
    expect(actions.isHeld('left')).toBe(false);
    expect(actions.isHeld('right')).toBe(true);
    touch.pointerMove(1, null); // off every button
    expect(actions.isHeld('right')).toBe(false);
    touch.pointerMove(1, 'left'); // and back on one
    expect(actions.isHeld('left')).toBe(true);
    touch.pointerUp(1);
    expect(actions.isHeld('left')).toBe(false);
  });

  it('holds several buttons with several fingers, each its own', () => {
    const { actions, touch } = setup();
    touch.pointerDown(1, 'right');
    touch.pointerDown(2, 'jump');
    touch.pointerDown(3, 'ability');
    expect(actions.poll()).toBe(INPUT_BIT.right | INPUT_BIT.jump | INPUT_BIT.ability);
    touch.pointerUp(2);
    expect(actions.poll()).toBe(INPUT_BIT.right | INPUT_BIT.ability);
  });

  it('two fingers on one button: it stays down until both lift', () => {
    const { actions, touch } = setup();
    touch.pointerDown(1, 'jump');
    touch.pointerDown(2, 'jump');
    touch.pointerUp(1);
    expect(actions.isHeld('jump')).toBe(true);
    touch.pointerUp(2);
    expect(actions.isHeld('jump')).toBe(false);
  });

  it('ignores a move from a pointer that never went down on the pad', () => {
    const { actions, touch } = setup();
    touch.pointerMove(9, 'jump');
    expect(actions.isHeld('jump')).toBe(false);
  });

  it('a finger that went down off every button can still slide onto one', () => {
    const { actions, touch } = setup();
    touch.pointerDown(1, null);
    touch.pointerMove(1, 'swap');
    expect(actions.isHeld('swap')).toBe(true);
  });

  it('pause and restart buttons announce themselves to the shell', () => {
    const { actions, touch } = setup();
    const heard: string[] = [];
    actions.onShellAction((a) => heard.push(a));
    touch.pointerDown(1, 'pause');
    touch.pointerUp(1);
    touch.pointerDown(1, 'restart');
    touch.pointerUp(1);
    expect(heard).toEqual(['pause', 'restart']);
  });

  it('reports what the fingers hold, so the buttons can be drawn pressed', () => {
    const { touch, changes } = setup();
    touch.pointerDown(1, 'left');
    touch.pointerDown(2, 'jump');
    touch.pointerUp(1);
    touch.pointerUp(2);
    expect(changes).toEqual([['left'], ['jump', 'left'], ['jump'], []]);
  });

  it('releaseAll lets go of every finger (the page was hidden)', () => {
    const { actions, touch } = setup();
    touch.pointerDown(1, 'left');
    touch.pointerDown(2, 'jump');
    touch.releaseAll();
    expect(actions.isHeld('left')).toBe(false);
    expect(actions.isHeld('jump')).toBe(false);
    expect(touch.held().size).toBe(0);
  });
});

describe('actionFromAttribute', () => {
  it('accepts action names only', () => {
    expect(actionFromAttribute('jump')).toBe('jump');
    expect(actionFromAttribute('nope')).toBeNull();
    expect(actionFromAttribute(null)).toBeNull();
    expect(actionFromAttribute(undefined)).toBeNull();
  });
});
