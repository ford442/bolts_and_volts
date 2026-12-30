/**
 * A minimal external store for `useSyncExternalStore`. The snapshot object is replaced only when a field actually
 * changes (`Object.is`), unchanged fields keep their identity, and listeners hear nothing otherwise: so React renders
 * on transitions, never per frame.
 */
export type Store<State extends object> = {
  getState: () => State;
  subscribe: (listener: () => void) => () => void;
  update: (patch: Partial<State>) => void;
};

export const createStore = <State extends object>(initial: State): Store<State> => {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update: (patch) => {
      if ((Object.keys(patch) as (keyof State)[]).every((key) => Object.is(state[key], patch[key]))) return;
      state = { ...state, ...patch };
      for (const listener of [...listeners]) listener();
    },
  };
};
