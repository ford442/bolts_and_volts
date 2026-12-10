import { describe, expect, it } from 'vitest';
import { addEntity, emptyDraft, moveEntity, openDraft } from '../../src/editor/document';
import { HANDLES } from '../../src/editor/geometry';
import { buildOverlay, KILL_MARGIN, killPlaneY, OVERLAY_COLORS, rgbaToColor } from '../../src/editor/overlay';
import { currentDraft, EDITOR_GRID_STEPS, editorReducer, gridStep, initialEditorState, isDirty } from '../../src/editor/state';
import {
  EDITOR_STORAGE_KEY,
  emptyStore,
  fileSource,
  levelSource,
  loadStore,
  MAX_STORED_DRAFTS,
  saveStore,
  sourceLevelId,
  withDraft,
  withLast,
  withoutDraft,
} from '../../src/editor/storage';
import type { ProgressStorage } from '../../src/game/session';
import type { LevelFile } from '../../src/lib/levelSchema';

const memoryStorage = (): ProgressStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
};

describe('editor state', () => {
  it('commits, previews, undoes and redoes, dropping a selection the undo removed', () => {
    let state = initialEditorState();
    expect(isDirty(state)).toBe(false);
    const withCrate = addEntity(state.history.present, 'crates', { position: { x: 1, y: 1 }, size: { x: 0.8, y: 0.8 } }).draft;
    state = editorReducer(state, { type: 'commit', draft: withCrate, selection: { kind: 'crates', index: 0 } });
    expect(isDirty(state)).toBe(true);
    expect(state.selection).toEqual({ kind: 'crates', index: 0 });

    // A drag shows a preview without touching the history; undo waits until it is committed or dropped.
    const dragged = moveEntity(withCrate, { kind: 'crates', index: 0 }, { x: 3, y: 1 });
    state = editorReducer(state, { type: 'preview', draft: dragged });
    expect(currentDraft(state)).toBe(dragged);
    expect(editorReducer(state, { type: 'undo' })).toBe(state);
    state = editorReducer(state, { type: 'preview', draft: null });
    expect(currentDraft(state)).toBe(withCrate);

    state = editorReducer(state, { type: 'undo' });
    expect(state.history.present).toEqual(emptyDraft());
    expect(state.selection).toBeNull();
    expect(isDirty(state)).toBe(false);
    state = editorReducer(state, { type: 'redo' });
    expect(state.history.present).toBe(withCrate);
    expect(editorReducer(state, { type: 'redo' })).toBe(state);
  });

  it('opens a draft with a fresh history and knows when it was saved', () => {
    let state = editorReducer(initialEditorState(), { type: 'commit', draft: addEntity(emptyDraft(), 'goals', { position: { x: 0, y: 0 }, size: { x: 1, y: 1 } }).draft });
    const { draft } = openDraft({ name: 'x', spawn: { x: 0, y: 0 } });
    state = editorReducer(state, { type: 'open', draft, source: levelSource('x'), label: 'x' });
    expect(state.history.past).toEqual([]);
    expect(isDirty(state)).toBe(false);
    // A restored autosave counts as unsaved until it is saved.
    const restored = editorReducer(state, { type: 'open', draft, source: levelSource('x'), label: 'x', restored: true, saved: null });
    expect(isDirty(restored)).toBe(true);
    const saved = editorReducer(restored, { type: 'saved', draft, source: fileSource('x.json'), label: 'x.json' });
    expect(isDirty(saved)).toBe(false);
    expect(saved.restored).toBe(false);
    expect(saved.source).toBe('file:x.json');
  });

  it('cycles the grid step and toggles the art', () => {
    let state = initialEditorState();
    expect(gridStep(state)).toBe(0.5);
    for (let i = 0; i < EDITOR_GRID_STEPS.length; i++) state = editorReducer(state, { type: 'grid', stepIndex: state.gridStepIndex + 1 });
    expect(gridStep(state)).toBe(0.5);
    state = editorReducer(state, { type: 'grid', grid: false });
    expect(state.grid).toBe(false);
    expect(editorReducer(state, { type: 'art', art: false }).art).toBe(false);
  });
});

describe('editor autosave store', () => {
  it('reads nothing usable as an empty store, and skips broken entries', () => {
    expect(loadStore(null)).toEqual(emptyStore());
    const storage = memoryStorage();
    storage.setItem(EDITOR_STORAGE_KEY, '{oops');
    expect(loadStore(storage)).toEqual(emptyStore());
    storage.setItem(EDITOR_STORAGE_KEY, JSON.stringify({ drafts: { a: { level: {}, savedAt: 1 }, b: { level: 3, savedAt: 1 }, c: null }, last: 7 }));
    expect(loadStore(storage)).toEqual({ drafts: { a: { level: {}, savedAt: 1 } }, last: null });
  });

  it('keeps the newest drafts and remembers the last source', () => {
    let store = emptyStore();
    for (let i = 0; i < MAX_STORED_DRAFTS + 3; i++) store = withDraft(store, levelSource(`l${i}`), { name: `l${i}` } as LevelFile, i);
    expect(Object.keys(store.drafts)).toHaveLength(MAX_STORED_DRAFTS);
    expect(store.drafts['level:l0']).toBeUndefined();
    expect(store.last).toBe(`level:l${MAX_STORED_DRAFTS + 2}`);
    store = withoutDraft(store, 'level:l5');
    expect(store.drafts['level:l5']).toBeUndefined();
    expect(withLast(store, 'new').last).toBe('new');
    expect(sourceLevelId('level:courier-1')).toBe('courier-1');
    expect(sourceLevelId('file:a.json')).toBeNull();

    const storage = memoryStorage();
    expect(saveStore(storage, store)).toBe(true);
    expect(loadStore(storage)).toEqual(store);
    const full: ProgressStorage = { getItem: () => null, removeItem: () => undefined, setItem: () => { throw new Error('quota'); } };
    expect(saveStore(full, store)).toBe(false);
    expect(saveStore(null, store)).toBe(false);
  });
});

describe('editor overlay', () => {
  const view = { min: { x: -50, y: -50 }, max: { x: 50, y: 50 } };

  it('finds the kill plane the simulation will use', () => {
    expect(killPlaneY({ killY: -3 } as LevelFile)).toBe(-3);
    expect(killPlaneY({ bounds: { min: { x: 0, y: -2 }, max: { x: 1, y: 1 } } } as LevelFile)).toBe(-2 - KILL_MARGIN);
    const platforms = [
      { position: { x: 0, y: 0 }, size: { x: 4, y: 1 } },
      { position: { x: 5, y: 1 }, size: { x: 2, y: 0.2 }, patrol: { x0: 5, y0: 1, x1: 5, y1: -4, speed: 1 } },
    ];
    expect(killPlaneY({ platforms } as LevelFile)).toBeCloseTo(-4.1 - KILL_MARGIN);
    // A patrol with no speed does not move, so its path does not count.
    const still = [platforms[0], { ...platforms[1], patrol: { ...platforms[1].patrol, speed: 0 } }];
    expect(killPlaneY({ platforms: still } as LevelFile)).toBeCloseTo(-0.5 - KILL_MARGIN);
    expect(killPlaneY({} as LevelFile)).toBeNull();
  });

  it('draws grips for the selection and links plates to their doors', () => {
    const { draft } = openDraft({
      spawn: { x: 0, y: 0 },
      doors: [{ id: 'gate', position: { x: 4, y: 1 }, size: { x: 0.4, y: 2 } }],
      plates: [{ position: { x: 1, y: 0 }, size: { x: 1, y: 0.2 }, target: 'gate' }],
    });
    const plain = buildOverlay({ draft, px: 0.01, view, selection: null, hover: null, arc: null, placement: null });
    expect(plain.some((quad) => quad.color === OVERLAY_COLORS.link)).toBe(true);
    expect(plain.some((quad) => quad.color === OVERLAY_COLORS.handle)).toBe(false);

    const selected = buildOverlay({ draft, px: 0.01, view, selection: { kind: 'plates', index: 0 }, hover: null, arc: null, placement: null });
    expect(selected.filter((quad) => quad.color === OVERLAY_COLORS.handle)).toHaveLength(HANDLES.length);
    expect(selected.some((quad) => quad.color === OVERLAY_COLORS.linkSelected)).toBe(true);
    // The spawn is a point: outlined, no resize grips.
    const spawn = buildOverlay({ draft, px: 0.01, view, selection: { kind: 'spawn', index: 0 }, hover: null, arc: null, placement: null });
    expect(spawn.some((quad) => quad.color === OVERLAY_COLORS.selected)).toBe(true);
    expect(spawn.some((quad) => quad.color === OVERLAY_COLORS.handle)).toBe(false);
  });

  it('keeps line widths in pixels and draws the arc and the placement', () => {
    const draft = emptyDraft();
    const at = (px: number) => buildOverlay({
      draft,
      px,
      view,
      selection: { kind: 'platforms', index: 0 },
      hover: null,
      arc: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }],
      placement: { kind: 'crates', box: { position: { x: 3, y: 3 }, size: { x: 1, y: 1 } } },
    });
    const handle = (quads: ReturnType<typeof at>) => quads.find((quad) => quad.color === OVERLAY_COLORS.handle);
    expect(handle(at(0.02))?.w).toBeCloseTo(2 * (handle(at(0.01))?.w ?? 0));
    const quads = at(0.01);
    expect(quads.filter((quad) => quad.color === OVERLAY_COLORS.arc).length).toBeGreaterThanOrEqual(2);
    expect(rgbaToColor([255, 0, 128, 64])).toBe(0xff008040);
    expect(rgbaToColor([255, 0, 128, 64], 255)).toBe(0xff0080ff);
  });
});
