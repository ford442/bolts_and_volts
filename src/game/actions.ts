import { INPUT_BIT } from './replay';

/**
 * The input layer between the devices and the game. Keyboard, gamepad and touch buttons all press and release the same
 * named actions here; the game loop asks once per tick which sim actions are down (`poll`), and the shell hears the
 * one-shot ones (`pause`, `restart`) as they are pressed. Nothing here knows about keys, buttons or fingers.
 *
 * - A held action is held by any number of sources at once (Space and a gamepad's A): it stays down until the last
 *   one lets go, so a source never releases another's hold.
 * - A press is **latched** until a tick consumes it: a tap that starts and ends between two ticks still reaches the
 *   simulation as one tick of "down", where reading the held state at the tick would have missed it.
 */

/** Held by the simulation's `InputState` (`swap` is the character key, also a tick input so replays carry it). */
export const SIM_ACTIONS = ['left', 'right', 'jump', 'ability', 'swap'] as const;
/** One-shot requests to the shell, not part of a tick. */
export const SHELL_ACTIONS = ['restart', 'pause'] as const;
export const ACTIONS = [...SIM_ACTIONS, ...SHELL_ACTIONS] as const;

export type SimAction = (typeof SIM_ACTIONS)[number];
export type ShellAction = (typeof SHELL_ACTIONS)[number];
export type Action = (typeof ACTIONS)[number];

export const isAction = (value: unknown): value is Action => typeof value === 'string' && (ACTIONS as readonly string[]).includes(value);
export const isShellAction = (action: Action): action is ShellAction => (SHELL_ACTIONS as readonly string[]).includes(action);

/** What the game loop needs from the input: the keys of the next tick, and to forget presses nobody will play. */
export type InputSource = {
  /** The keys for the next tick (`INPUT_BIT`), consuming the latched presses. */
  poll(): number;
  /** Drop latched presses (the game is paused, or a level was just loaded): held actions stay held. */
  discard(): void;
};

const SIM_BIT: Record<SimAction, number> = {
  left: INPUT_BIT.left,
  right: INPUT_BIT.right,
  jump: INPUT_BIT.jump,
  ability: INPUT_BIT.ability,
  swap: INPUT_BIT.swap,
};

export class Actions implements InputSource {
  private readonly holders: Record<Action, Set<string>> = {
    left: new Set(), right: new Set(), jump: new Set(), ability: new Set(), swap: new Set(), restart: new Set(), pause: new Set(),
  };
  private readonly latched: Record<SimAction, boolean> = { left: false, right: false, jump: false, ability: false, swap: false };
  private readonly listeners = new Set<(action: ShellAction) => void>();
  private suspended = false;

  /**
   * `source` names who holds it ("kb:Space", "pad0:jump:0", "touch:3"). Pressing again from the same source (key
   * auto-repeat, a button still down at the next poll) changes nothing. A shell action is announced on a fresh press.
   */
  press(action: Action, source: string): void {
    if (this.suspended) return;
    const holders = this.holders[action];
    if (holders.has(source)) return;
    holders.add(source);
    if (isShellAction(action)) {
      for (const listener of [...this.listeners]) listener(action);
    } else {
      this.latched[action] = true;
    }
  }

  release(action: Action, source: string): void {
    this.holders[action].delete(source);
  }

  /** Let go of everything `source` holds, for every source whose name starts with `prefix` ("kb:", "touch:"). */
  releaseSources(prefix: string): void {
    for (const action of ACTIONS) {
      for (const source of [...this.holders[action]]) if (source.startsWith(prefix)) this.holders[action].delete(source);
    }
  }

  releaseAll(): void {
    for (const action of ACTIONS) this.holders[action].clear();
  }

  isHeld(action: Action): boolean {
    return this.holders[action].size > 0;
  }

  poll(): number {
    let bits = 0;
    for (const action of SIM_ACTIONS) {
      if (this.holders[action].size > 0 || this.latched[action]) bits |= SIM_BIT[action];
      this.latched[action] = false;
    }
    return bits;
  }

  discard(): void {
    for (const action of SIM_ACTIONS) this.latched[action] = false;
  }

  /** The shell's one-shot actions (`pause`, `restart`), as they are pressed. Returns the way to stop listening. */
  onShellAction(listener: (action: ShellAction) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /**
   * While suspended (a key is being captured for rebinding) nothing can press, and everything held is let go, so the
   * game neither sees the key nor is left holding a button the player pressed before.
   */
  suspend(on: boolean): void {
    this.suspended = on;
    if (on) {
      this.releaseAll();
      this.discard();
    }
  }

  get isSuspended(): boolean { return this.suspended; }
}
