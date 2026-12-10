import { ACTIONS, type Action, type Actions } from './actions';
import type { PadBindings } from './bindings';

/**
 * Gamepads as a source of actions. The Gamepad API has no button events, so the loop calls `poll()` once per frame:
 * every connected pad's bound buttons (and the left stick, for left / right) press and release their actions, and a
 * pad that vanished lets go of everything it held. Standard mapping assumed (`mapping: "standard"`); other pads are
 * read the same way and bind what their button numbers happen to be.
 */

/** The part of `Gamepad` that is read. */
export type PadState = {
  connected?: boolean;
  buttons: ArrayLike<{ pressed: boolean }>;
  axes: ArrayLike<number>;
};

/** Stick past this steers; it keeps steering until it falls back under the release point (no flicker at the edge). */
export const STICK_PRESS = 0.5;
export const STICK_RELEASE = 0.3;

const SOURCE = 'pad';

export class GamepadInput {
  private readonly actions: Actions;
  private readonly bindings: () => PadBindings;
  private readonly getPads: () => ArrayLike<PadState | null>;
  /** Sources held after the last poll -> the action each holds. */
  private held = new Map<string, Action>();

  constructor(
    actions: Actions,
    bindings: () => PadBindings,
    getPads: () => ArrayLike<PadState | null> = () => (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : []),
  ) {
    this.actions = actions;
    this.bindings = bindings;
    this.getPads = getPads;
  }

  /** Read every pad now. Call once per rendered frame, before the frame's ticks. */
  poll(): void {
    const next = new Map<string, Action>();
    const bindings = this.bindings();
    const pads = this.getPads();
    for (let index = 0; index < pads.length; index++) {
      const pad = pads[index];
      if (!pad || pad.connected === false) continue;
      for (const action of ACTIONS) {
        for (const button of bindings[action]) {
          if (pad.buttons[button]?.pressed) next.set(`${SOURCE}${index}:${action}:${button}`, action);
        }
      }
      const x = pad.axes[0] ?? 0;
      const leftSource = `${SOURCE}${index}:stick:left`;
      const rightSource = `${SOURCE}${index}:stick:right`;
      if (x < -(this.held.has(leftSource) ? STICK_RELEASE : STICK_PRESS)) next.set(leftSource, 'left');
      if (x > (this.held.has(rightSource) ? STICK_RELEASE : STICK_PRESS)) next.set(rightSource, 'right');
    }
    for (const [source, action] of this.held) if (!next.has(source)) this.actions.release(action, source);
    for (const [source, action] of next) if (!this.held.has(source)) this.actions.press(action, source);
    this.held = next;
  }

  /** Let go of everything (the page was hidden, or the controls screen took over). */
  reset(): void {
    for (const [source, action] of this.held) this.actions.release(action, source);
    this.held = new Map();
  }
}

/**
 * The first button that goes down on any pad that was not down in `previous`: for "press a button" while rebinding.
 * `previous` is updated to the buttons now down, so call it once per frame with the same set.
 */
export const newlyPressedButton = (pads: ArrayLike<PadState | null>, previous: Set<string>): number | null => {
  let found: number | null = null;
  const down = new Set<string>();
  for (let index = 0; index < pads.length; index++) {
    const pad = pads[index];
    if (!pad || pad.connected === false) continue;
    for (let button = 0; button < pad.buttons.length; button++) {
      if (!pad.buttons[button].pressed) continue;
      const key = `${index}:${button}`;
      down.add(key);
      if (found === null && !previous.has(key)) found = button;
    }
  }
  previous.clear();
  for (const key of down) previous.add(key);
  return found;
};
