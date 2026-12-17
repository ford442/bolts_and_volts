import type { Game } from '../wasm/loader';
import type { ReplayRecorder } from './replay';

/**
 * Saved simulation states (`Game.saveState` / `loadState`; format: docs/architecture/replays.md, "State"). A state is
 * a copy of the simulation's dynamic state for the level it was taken on; restoring it makes the simulation run on
 * exactly as it would have from that tick, given the same keys. The bytes are opaque here: only the module reads them.
 *
 * A restored run is no longer the input stream since the load, so it must never become a best run, a ghost or an
 * exported replay: `restoreSimState` takes the recorder and clears it. Pass `null` only where nothing is recorded.
 */

export type StateGame = Pick<Game, 'saveState' | 'statePtr' | 'stateBuffer' | 'loadState' | 'stateHash'>;

/** Only the heap view: read it after every call that may grow memory, never cache it. */
export type StateHeap = { readonly HEAPU8: Uint8Array };

/** A copy of the current state (it stays valid after the module's buffer is reused). */
export const saveSimState = (module: StateHeap, game: StateGame): Uint8Array => {
  const length = game.saveState();
  const at = game.statePtr();
  return module.HEAPU8.slice(at, at + length);
};

/**
 * Restore `state`. False, and nothing changed, for a state of another level, simulation version or format, or a damaged
 * one. On success the recorder (if any) is cleared: the run in progress is no longer a replay.
 */
export const restoreSimState = (module: StateHeap, game: StateGame, state: Uint8Array, recorder: ReplayRecorder | null): boolean => {
  const at = game.stateBuffer(state.length);
  // stateBuffer may have grown memory: the HEAPU8 read here is the current one.
  module.HEAPU8.set(state, at);
  if (!game.loadState(at, state.length)) return false;
  recorder?.clear();
  return true;
};
