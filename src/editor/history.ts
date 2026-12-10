/**
 * Undo / redo over immutable documents: the past, the present and the undone future, each a whole document (drafts
 * share their unchanged parts, so this costs little). A drag is one step: the editor previews it without touching the
 * history and commits once on release.
 */

export type History<T> = { readonly past: readonly T[]; readonly present: T; readonly future: readonly T[] };

/** Steps kept; older ones are dropped. */
export const HISTORY_LIMIT = 200;

export const createHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] });

/** Make `next` the present (a no-op when it is the present already). Clears the redo list. */
export const commit = <T>(history: History<T>, next: T, limit = HISTORY_LIMIT): History<T> => {
  if (Object.is(next, history.present)) return history;
  const past = [...history.past, history.present];
  return { past: past.length > limit ? past.slice(past.length - limit) : past, present: next, future: [] };
};

export const canUndo = <T>(history: History<T>): boolean => history.past.length > 0;
export const canRedo = <T>(history: History<T>): boolean => history.future.length > 0;

export const undo = <T>(history: History<T>): History<T> => {
  if (!canUndo(history)) return history;
  const past = history.past.slice(0, -1);
  return { past, present: history.past[history.past.length - 1], future: [history.present, ...history.future] };
};

export const redo = <T>(history: History<T>): History<T> => {
  if (!canRedo(history)) return history;
  const [present, ...future] = history.future;
  return { past: [...history.past, history.present], present, future };
};
