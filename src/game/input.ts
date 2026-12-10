import { isShellAction, type Action, type Actions } from './actions';
import { actionsForKey, type KeyBindings } from './bindings';

/**
 * Keys the game owns whatever they are bound to: the browser would otherwise act on them as well (Space presses a
 * focused button again, the arrows move a focused level dropdown or volume slider and scroll the page).
 */
const ALWAYS_CANCEL_CODES: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space']);

type Modifiers = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey'>;
type PressInfo = Modifiers & Pick<KeyboardEvent, 'repeat'>;

const hasCommandModifier = (e: Modifiers): boolean => e.ctrlKey || e.metaKey || e.altKey;

/**
 * A press that is meant for the game's one-shot keys (restart, pause, digits, authoring): no Ctrl / Meta / Alt (those
 * are browser shortcuts: Ctrl+R reloads the page, Alt+1 can switch tabs) and not a held key's auto-repeat.
 */
export const isPlainPress = (e: PressInfo): boolean => !hasCommandModifier(e) && !e.repeat;

/** Elements where typing is the point: the game must leave their keys alone. */
const isTextEntry = (target: EventTarget | null): boolean => {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'color'].includes(target.type);
};

const FORM_CONTROL_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
export const isFormControl = (target: unknown): boolean =>
  typeof target === 'object' && target !== null && FORM_CONTROL_TAGS.has(String((target as { tagName?: unknown }).tagName));

type KeyTarget = Pick<Window, 'addEventListener' | 'removeEventListener'>;
type VisibilityTarget = Pick<Document, 'addEventListener' | 'removeEventListener' | 'hidden'>;

const SOURCE = 'kb:';

/**
 * The keyboard as a source of actions: a key bound to an action presses it on keydown and releases it on keyup (the
 * bindings are read at each event, so a rebind applies at once). Held movement keys reach the simulation through
 * `Actions.poll`; `pause` and `restart` are heard by the shell. The digit and authoring hotkeys are not actions: see
 * hotkeys.ts.
 */
export class KeyboardInput {
  private readonly onKeyDown = (e: KeyboardEvent) => this.handleKey(e, true);
  private readonly onKeyUp = (e: KeyboardEvent) => this.handleKey(e, false);
  // A key released while the window was not focused (alt-tab, a dialog, devtools) never sends its keyup here.
  private readonly onBlur = () => this.reset();
  private readonly onVisibilityChange = () => { if (this.doc?.hidden) this.reset(); };

  private readonly actions: Actions;
  private readonly bindings: () => KeyBindings;
  private readonly target: KeyTarget;
  private readonly doc: VisibilityTarget | null;

  constructor(
    actions: Actions,
    bindings: () => KeyBindings,
    target: KeyTarget = window,
    doc: VisibilityTarget | null = typeof document === 'undefined' ? null : document,
  ) {
    this.actions = actions;
    this.bindings = bindings;
    this.target = target;
    this.doc = doc;
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
    doc?.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  private handleKey(e: KeyboardEvent, down: boolean) {
    const bound: Action[] = actionsForKey(this.bindings(), e.code);
    // The held and character keys are the game's (the browser must not also act on them); Pause and Restart keep
    // their default action (Escape closes an open dropdown, R with a modifier reloads).
    const owned = ALWAYS_CANCEL_CODES.has(e.code) || bound.some((action) => action !== 'pause' && action !== 'restart');
    const cancels = owned && !hasCommandModifier(e) && !isTextEntry(e.target);
    // Both edges: a button activates on Space's keyup in some browsers, its keydown in others.
    if (cancels) e.preventDefault();
    for (const action of bound) {
      const source = SOURCE + e.code;
      if (!down) {
        this.actions.release(action, source);
      } else if (!isShellAction(action) && action !== 'swap') {
        this.actions.press(action, source);
      } else if (isPlainPress(e) && !(e.code === 'Escape' && isFormControl(e.target))) {
        // One-shot keys (swap, pause, restart) keep clear of browser shortcuts: Meta+C is a copy, Ctrl+R a reload.
        // Not in a focused select either, where Escape closes its list.
        this.actions.press(action, source);
      }
    }
  }

  /** Forget every held key (focus lost: nothing will report their release). */
  reset() {
    this.actions.releaseSources(SOURCE);
  }

  dispose() {
    this.reset();
    this.target.removeEventListener('keydown', this.onKeyDown);
    this.target.removeEventListener('keyup', this.onKeyUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.doc?.removeEventListener('visibilitychange', this.onVisibilityChange);
  }
}
