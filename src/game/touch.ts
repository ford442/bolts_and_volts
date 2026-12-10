import { isAction, type Action, type Actions } from './actions';

/**
 * On-screen buttons as a source of actions, driven by Pointer Events. Each finger (pointer id) holds at most one
 * button at a time and can slide from one to another, so a thumb can roll from left to right on the d-pad. Multiple
 * fingers hold multiple buttons. The DOM part (finding the button under a point) is in TouchControls.tsx; this class
 * only keeps the books, so it is unit-tested without a browser.
 */

/** The action named by a `data-action` attribute, or null when it names none. */
export const actionFromAttribute = (value: string | null | undefined): Action | null => (isAction(value) ? value : null);

const SOURCE = 'touch:';

export class TouchInput {
  private readonly actions: Actions;
  private readonly onChange: (held: ReadonlySet<Action>) => void;
  private readonly fingers = new Map<number, Action>();
  /** Pointers that went down on the pad, whether or not they are over a button now (they may slide onto one). */
  private readonly tracking = new Set<number>();

  /** `onChange` hears the set of buttons held by fingers whenever it changes (to draw them pressed). */
  constructor(actions: Actions, onChange: (held: ReadonlySet<Action>) => void = () => undefined) {
    this.actions = actions;
    this.onChange = onChange;
  }

  /** A pointer went down over `action`'s button (null: over the pad but on no button). */
  pointerDown(pointerId: number, action: Action | null): void {
    this.tracking.add(pointerId);
    this.move(pointerId, action);
  }

  /** The pointer moved: now over `action`'s button, or over none. Sliding onto another button hands the hold over. */
  pointerMove(pointerId: number, action: Action | null): void {
    if (this.tracking.has(pointerId)) this.move(pointerId, action);
  }

  pointerUp(pointerId: number): void {
    this.move(pointerId, null);
    this.tracking.delete(pointerId);
  }

  /** A finger that was holding something lost its pointer (the page was hidden, a system gesture took it). */
  releaseAll(): void {
    for (const id of [...this.tracking]) this.pointerUp(id);
    this.actions.releaseSources(SOURCE);
  }

  held(): ReadonlySet<Action> {
    return new Set(this.fingers.values());
  }

  private move(pointerId: number, action: Action | null): void {
    const previous = this.fingers.get(pointerId) ?? null;
    if (previous === action) return;
    if (previous) this.actions.release(previous, SOURCE + pointerId);
    if (action) {
      this.fingers.set(pointerId, action);
      this.actions.press(action, SOURCE + pointerId);
    } else {
      this.fingers.delete(pointerId);
    }
    this.onChange(this.held());
  }
}
