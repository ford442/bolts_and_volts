import { describe, expect, it, vi } from 'vitest';
import { createStore } from '../../src/game/runtime/store';

describe('createStore', () => {
  it('replaces the snapshot and tells listeners only when a field changes', () => {
    const list = ['a'];
    const store = createStore({ count: 0, list });
    const listener = vi.fn();
    store.subscribe(listener);
    const first = store.getState();

    store.update({});
    store.update({ count: 0, list });
    expect(store.getState()).toBe(first);
    expect(listener).not.toHaveBeenCalled();

    store.update({ count: 1 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getState()).not.toBe(first);
    expect(store.getState().list).toBe(list);
    expect(first.count).toBe(0);
  });

  it('stops telling a listener that unsubscribed', () => {
    const store = createStore({ count: 0 });
    const listener = vi.fn();
    store.subscribe(listener)();
    store.update({ count: 1 });
    expect(listener).not.toHaveBeenCalled();
  });
});
