import type { InputState } from '../wasm/loader';

/**
 * Keys the game owns while it is running. The browser would otherwise act on them as well: Space presses a focused
 * button again, the arrows move a focused level dropdown or volume slider (and scroll the page).
 */
const GAME_KEY_CODES: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']);

type Modifiers = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey'>;
type PressInfo = Modifiers & Pick<KeyboardEvent, 'repeat'>;

const hasCommandModifier = (e: Modifiers): boolean => e.ctrlKey || e.metaKey || e.altKey;

/**
 * A press that is meant for the game's one-shot hotkeys (R, C, digits, authoring): no Ctrl / Meta / Alt (those are
 * browser shortcuts: Ctrl+R reloads the page, Alt+1 can switch tabs) and not a held key's auto-repeat.
 */
export const isPlainPress = (e: PressInfo): boolean => !hasCommandModifier(e) && !e.repeat;

/** Elements where typing is the point: the game must leave their keys alone. */
const isTextEntry = (target: EventTarget | null): boolean => {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'color'].includes(target.type);
};

type KeyTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;
type VisibilityTarget = Pick<Document, 'addEventListener' | 'removeEventListener' | 'hidden'>;

/** Held-key state for the keys the simulation reads. One-shot keys (R, C, digits, authoring) are handled as events. */
export class KeyboardInput {
  private held = { ArrowLeft: false, ArrowRight: false, Space: false, KeyE: false };

  private readonly onKeyDown = (e: KeyboardEvent) => this.handleKey(e, true);
  private readonly onKeyUp = (e: KeyboardEvent) => this.handleKey(e, false);
  // A key released while the window was not focused (alt-tab, a dialog, devtools) never sends its keyup here.
  private readonly onBlur = () => this.reset();
  private readonly onVisibilityChange = () => { if (this.doc?.hidden) this.reset(); };

  private readonly target: KeyTarget;
  private readonly doc: VisibilityTarget | null;

  constructor(
    target: KeyTarget = window,
    doc: VisibilityTarget | null = typeof document === 'undefined' ? null : document,
  ) {
    this.target = target;
    this.doc = doc;
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
    doc?.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  private handleKey(e: KeyboardEvent, down: boolean) {
    // Both edges: a button activates on Space's keyup in some browsers, its keydown in others.
    if (GAME_KEY_CODES.has(e.code) && !hasCommandModifier(e) && !isTextEntry(e.target)) e.preventDefault();
    this.set(e.code, down);
  }

  private set(code: string, down: boolean) {
    if (code in this.held) this.held[code as keyof typeof this.held] = down;
  }

  /** Forget every held key (focus lost: nothing will report their release). */
  reset() {
    this.held = { ArrowLeft: false, ArrowRight: false, Space: false, KeyE: false };
  }

  /** Fresh object per call: `handleInput` is an embind value_object, so it copies the fields anyway. */
  snapshot(): InputState {
    return {
      left: this.held.ArrowLeft,
      right: this.held.ArrowRight,
      jump: this.held.Space,
      abilityKey: this.held.KeyE,
    };
  }

  dispose() {
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.doc?.removeEventListener('visibilitychange', this.onVisibilityChange);
  }
}
