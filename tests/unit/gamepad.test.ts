import { describe, expect, it } from 'vitest';
import { Actions } from '../../src/game/actions';
import { defaultBindings } from '../../src/game/bindings';
import { GamepadInput, STICK_PRESS, STICK_RELEASE, newlyPressedButton, type PadState } from '../../src/game/gamepad';
import { INPUT_BIT } from '../../src/game/replay';

const pad = (down: number[] = [], x = 0, connected = true): PadState => ({
  connected,
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i) })),
  axes: [x, 0, 0, 0],
});

const setup = (pads: Array<PadState | null> = []) => {
  const actions = new Actions();
  const state = { pads };
  const bindings = defaultBindings().gamepad;
  const input = new GamepadInput(actions, () => bindings, () => state.pads);
  const shell: string[] = [];
  actions.onShellAction((a) => shell.push(a));
  return { actions, state, input, shell, bindings };
};

describe('GamepadInput', () => {
  it('presses the actions of the buttons that are down, and releases them when they come up', () => {
    const { actions, state, input } = setup([pad([0, 15])]);
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.jump | INPUT_BIT.right);
    input.poll(); // same frame state: nothing new to latch
    expect(actions.poll()).toBe(INPUT_BIT.jump | INPUT_BIT.right); // still held
    state.pads = [pad([15])];
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.right);
    state.pads = [pad()];
    input.poll();
    expect(actions.poll()).toBe(0);
  });

  it('maps the character, ability, restart and pause buttons', () => {
    const { actions, state, input, shell } = setup([pad([2, 3])]);
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.ability | INPUT_BIT.swap);
    state.pads = [pad([8, 9])];
    input.poll();
    expect(shell).toEqual(['restart', 'pause']);
  });

  it('a tap that came and went between two polls is invisible to a poll, but one that landed on a poll is latched for the tick', () => {
    const { actions, state, input } = setup([pad([3])]);
    input.poll();
    state.pads = [pad()]; // released before the tick reads it
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.swap);
    expect(actions.poll()).toBe(0);
  });

  it('steers with the left stick, with hysteresis at the edge', () => {
    const { actions, state, input } = setup([pad([], -(STICK_PRESS + 0.01))]);
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.left);
    state.pads = [pad([], -(STICK_PRESS - 0.1))]; // under the press point but over the release point: still steering
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.left);
    state.pads = [pad([], -(STICK_RELEASE - 0.05))];
    input.poll();
    expect(actions.poll()).toBe(0);
    state.pads = [pad([], STICK_PRESS - 0.1)]; // a drifting stick under the press point never steers
    input.poll();
    expect(actions.poll()).toBe(0);
    state.pads = [pad([], 0.9)];
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.right);
  });

  it('lets go of everything a pad held when it is unplugged, and ignores disconnected ones', () => {
    const { actions, state, input } = setup([pad([0], 0.9)]);
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.jump | INPUT_BIT.right);
    state.pads = [null];
    input.poll();
    expect(actions.poll()).toBe(0);
    state.pads = [pad([0], 0.9, false)];
    input.poll();
    expect(actions.poll()).toBe(0);
  });

  it('reads a second pad, and keeps an action down while either pad holds it', () => {
    const { actions, state, input } = setup([pad([0]), pad([0])]);
    input.poll();
    state.pads = [pad(), pad([0])];
    input.poll();
    expect(actions.poll() & INPUT_BIT.jump).toBeTruthy();
    state.pads = [pad(), pad()];
    input.poll();
    expect(actions.poll()).toBe(0);
  });

  it('follows a rebind: the old button is let go, the new one counts', () => {
    const { actions, state, input, bindings } = setup([pad([0])]);
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.jump);
    bindings.jump = [1];
    state.pads = [pad([0])];
    input.poll();
    expect(actions.poll()).toBe(0);
    state.pads = [pad([1])];
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.jump);
  });

  it('reset releases everything', () => {
    const { actions, input } = setup([pad([0, 14])]);
    input.poll();
    expect(actions.poll()).toBe(INPUT_BIT.jump | INPUT_BIT.left);
    input.reset();
    expect(actions.poll()).toBe(0);
  });
});

describe('newlyPressedButton', () => {
  it('reports a button once, when it goes down', () => {
    const previous = new Set<string>();
    expect(newlyPressedButton([pad()], previous)).toBeNull();
    expect(newlyPressedButton([pad([4])], previous)).toBe(4);
    expect(newlyPressedButton([pad([4])], previous)).toBeNull(); // still held
    expect(newlyPressedButton([pad([4, 5])], previous)).toBe(5);
    expect(newlyPressedButton([pad()], previous)).toBeNull();
    expect(newlyPressedButton([pad([4])], previous)).toBe(4);
  });
  it('ignores missing and disconnected pads', () => {
    expect(newlyPressedButton([null, pad([1], 0, false)], new Set())).toBeNull();
  });
});
