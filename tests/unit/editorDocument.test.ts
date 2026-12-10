import { describe, expect, it } from 'vitest';
import {
  addEntity,
  addEntityAt,
  draftExtent,
  duplicateEntity,
  emptyDraft,
  entityBox,
  entityCounts,
  moveEntity,
  openDraft,
  patrolEnds,
  removeEntity,
  renameId,
  round,
  selectionExists,
  selectionForPath,
  setEntityBox,
  setLevelField,
  setPatrolEnd,
  targetIds,
  targetLinks,
  uniqueId,
  updateEntry,
} from '../../src/editor/document';
import { DOG_SIZE, KIND_INFO } from '../../src/editor/kinds';
import type { LevelFile } from '../../src/lib/levelSchema';
import { validateLevel } from '../../src/lib/levelValidator';

const box = (x: number, y: number, w = 1, h = 1) => ({ position: { x, y }, size: { x: w, y: h } });

describe('openDraft', () => {
  it('reads a level as the loader does: invalid entries dropped, issues reported', () => {
    const { draft, issues } = openDraft({
      spawn: { x: 1, y: 2 },
      platforms: [box(0, 0, 4, 0.4), { position: { x: 'no' }, size: { x: 1, y: 1 } }],
      goals: [box(3, 1)],
      bogus: true,
    });
    expect(draft.platforms).toEqual([box(0, 0, 4, 0.4)]);
    expect(draft.goals).toEqual([box(3, 1)]);
    expect((draft as Record<string, unknown>).bogus).toBeUndefined();
    expect(issues.map((issue) => issue.path)).toEqual(expect.arrayContaining(['platforms[1].position.x', 'bogus']));
  });

  it('turns a legacy terminal index into a target id, naming the hazard when it has none', () => {
    const { draft } = openDraft({
      platforms: [box(0, 0)],
      hazards: [box(1, 1), box(2, 2)],
      terminals: [{ ...box(5, 5), disablesHazard: 1 }],
    });
    expect(draft.hazards?.[1].id).toBe('hazard-1');
    expect(draft.terminals?.[0]).toEqual({ ...box(5, 5), target: 'hazard-1' });
  });

  it('starts from a small playable level when given nothing usable', () => {
    const { draft } = openDraft('not a level');
    expect(draft).toEqual(emptyDraft());
    expect(validateLevel(emptyDraft())).toEqual([]);
  });
});

describe('adding and selecting', () => {
  it('appends a box entry with the defaults its kind needs and selects it', () => {
    let draft: LevelFile = emptyDraft();
    const door = addEntityAt(draft, 'doors', { x: 4, y: 1.5 });
    draft = door.draft;
    expect(door.selection).toEqual({ kind: 'doors', index: 0 });
    expect(draft.doors?.[0]).toEqual({ ...box(4, 1.5, KIND_INFO.doors.size.x, KIND_INFO.doors.size.y), id: 'door-1' });
    const plate = addEntityAt(draft, 'plates', { x: 2, y: 0.1 });
    expect(plate.draft.plates?.[0].target).toBe('door-1');
    const launcher = addEntityAt(plate.draft, 'launchers', { x: 0, y: 0 });
    expect(launcher.draft.launchers?.[0].velocity).toEqual({ x: 0, y: 12 });
    const cat = addEntityAt(launcher.draft, 'cats', { x: 10, y: 0 });
    expect(cat.draft.cats?.[0].patrol).toEqual({ x0: 8, x1: 12, speed: 1.2 });
    expect(validateLevel(cat.draft)).toEqual([]);
  });

  it('sets the payload, spawn and partner (replacing any) and reports their boxes', () => {
    const { draft, selection } = addEntity(emptyDraft(), 'partner', box(3, 0.5));
    expect(selection).toEqual({ kind: 'partner', index: 0 });
    expect(draft.partner).toEqual({ x: 3, y: 0.5 });
    expect(entityBox(draft, selection)).toEqual({ position: { x: 3, y: 0.5 }, size: DOG_SIZE });
    const withPayload = addEntity(draft, 'payload', box(1, 1, 0.5, 0.5)).draft;
    expect(withPayload.payload).toEqual(box(1, 1, 0.5, 0.5));
    expect(entityCounts(withPayload)).toMatchObject({ payload: 1, spawn: 1, partner: 1, platforms: 1, goals: 1, doors: 0 });
  });

  it('maps validator paths to selections', () => {
    expect(selectionForPath('platforms[3].size.y')).toEqual({ kind: 'platforms', index: 3 });
    expect(selectionForPath('payload.size')).toEqual({ kind: 'payload', index: 0 });
    expect(selectionForPath('spawn')).toEqual({ kind: 'spawn', index: 0 });
    expect(selectionForPath('platforms')).toBeNull();
    expect(selectionForPath('camera.followY')).toBeNull();
    expect(selectionForPath('')).toBeNull();
  });

  it('knows whether a selection still exists (after an undo removed it)', () => {
    const draft = emptyDraft();
    expect(selectionExists(draft, { kind: 'platforms', index: 0 })).toBe(true);
    expect(selectionExists(draft, { kind: 'platforms', index: 1 })).toBe(false);
    expect(selectionExists(draft, { kind: 'payload', index: 0 })).toBe(false);
    expect(selectionExists(draft, null)).toBe(false);
  });
});

describe('editing', () => {
  it('never mutates the draft it is given', () => {
    const draft = emptyDraft();
    const before = structuredClone(draft);
    moveEntity(draft, { kind: 'platforms', index: 0 }, { x: 9, y: 9 });
    setEntityBox(draft, { kind: 'goals', index: 0 }, box(0, 0, 3, 3));
    removeEntity(draft, { kind: 'goals', index: 0 });
    addEntityAt(draft, 'crates', { x: 1, y: 1 });
    expect(draft).toEqual(before);
  });

  it('moves a patrol along with its entity, and rounds away float noise', () => {
    const { draft } = openDraft({
      platforms: [{ ...box(0, 0, 2, 0.4), patrol: { x0: -2, y0: 0, x1: 2, y1: 1, speed: 1 } }],
      cats: [{ ...box(5, 0), patrol: { x0: 3, x1: 7, speed: 1 } }],
    });
    const moved = moveEntity(draft, { kind: 'platforms', index: 0 }, { x: 0.1 + 0.2, y: 1 });
    expect(moved.platforms?.[0].position).toEqual({ x: 0.3, y: 1 });
    expect(moved.platforms?.[0].patrol).toEqual({ x0: -1.7, y0: 1, x1: 2.3, y1: 2, speed: 1 });
    const cat = moveEntity(moved, { kind: 'cats', index: 0 }, { x: 6, y: 3 });
    expect(cat.cats?.[0].patrol).toEqual({ x0: 4, x1: 8, speed: 1 });
    expect(patrolEnds(cat, { kind: 'cats', index: 0 })).toEqual([{ x: 4, y: 3 }, { x: 8, y: 3 }]);
    expect(round(0.1 + 0.2)).toBe(0.3);
  });

  it('drags one patrol end (a platform on both axes, a cat or hazard along x)', () => {
    const { draft } = openDraft({
      platforms: [{ ...box(0, 0), patrol: { x0: -2, y0: 0, x1: 2, y1: 0, speed: 1 } }],
      hazards: [{ ...box(5, 1), patrol: { x0: 3, x1: 7, speed: 1 } }],
    });
    const platform = setPatrolEnd(draft, { kind: 'platforms', index: 0 }, 1, { x: 4, y: 3 });
    expect(platform.platforms?.[0].patrol).toEqual({ x0: -2, y0: 0, x1: 4, y1: 3, speed: 1 });
    // The platform's centre moves onto the new path (where the simulation would start it), so nothing is flagged.
    expect(platform.platforms?.[0].position).toEqual({ x: -0.4, y: 0.8 });
    expect(validateLevel(platform).filter((issue) => issue.path.startsWith('platforms'))).toEqual([]);
    const hazard = setPatrolEnd(draft, { kind: 'hazards', index: 0 }, 0, { x: 1, y: 9 });
    expect(hazard.hazards?.[0].patrol).toEqual({ x0: 1, x1: 7, speed: 1 });
    // No patrol: nothing to drag.
    expect(setPatrolEnd(emptyDraft(), { kind: 'platforms', index: 0 }, 0, { x: 1, y: 1 })).toEqual(emptyDraft());
  });

  it('removes entries, leaving an emptied list out of the file', () => {
    const draft = removeEntity(emptyDraft(), { kind: 'goals', index: 0 });
    expect('goals' in draft).toBe(false);
    expect(removeEntity(draft, { kind: 'spawn', index: 0 }).spawn).toBeUndefined();
    expect(removeEntity(draft, { kind: 'goals', index: 4 })).toBe(draft);
  });

  it('duplicates with an offset and a fresh id', () => {
    const { draft } = openDraft({ platforms: [box(0, 0)], doors: [{ ...box(1, 1), id: 'gate' }], plates: [{ ...box(0, 0), target: 'gate' }] });
    const copy = duplicateEntity(draft, { kind: 'doors', index: 0 }, { x: 1, y: 0 });
    expect(copy?.selection).toEqual({ kind: 'doors', index: 1 });
    expect(copy?.draft.doors?.[1]).toEqual({ ...box(2, 1), id: 'door-1' });
    expect(duplicateEntity(draft, { kind: 'spawn', index: 0 }, { x: 1, y: 0 })).toBeNull();
  });

  it('renames an id and every target that named it', () => {
    const { draft } = openDraft({
      platforms: [box(0, 0)],
      doors: [{ ...box(1, 1), id: 'gate' }],
      plates: [{ ...box(0, 0), target: 'gate' }, { ...box(0, 0), target: 'other' }],
      terminals: [{ ...box(0, 0), target: 'gate' }],
    });
    const renamed = renameId(draft, { kind: 'doors', index: 0 }, ' front-gate ');
    expect(renamed.doors?.[0].id).toBe('front-gate');
    expect(renamed.plates?.map((plate) => plate.target)).toEqual(['front-gate', 'other']);
    expect(renamed.terminals?.[0].target).toBe('front-gate');
    // A door needs an id; a hazard's can go.
    expect(renameId(draft, { kind: 'doors', index: 0 }, '  ')).toBe(draft);
    const hazard = openDraft({ platforms: [box(0, 0)], hazards: [{ ...box(1, 1), id: 'zap' }] }).draft;
    expect(renameId(hazard, { kind: 'hazards', index: 0 }, '').hazards?.[0]).toEqual(box(1, 1));
  });

  it('lists ids, picks unused ones and links targets to their door or hazard', () => {
    const { draft } = openDraft({
      platforms: [box(0, 0)],
      doors: [{ ...box(1, 1), id: 'door-1' }],
      hazards: [{ ...box(2, 2), id: 'zap' }, box(3, 3)],
      plates: [{ ...box(0, 0), target: 'zap' }, { ...box(0, 0), target: 'nowhere' }],
      terminals: [{ ...box(0, 0), target: 'door-1' }],
    });
    expect(targetIds(draft)).toEqual(['door-1', 'zap']);
    expect(uniqueId(draft, 'door')).toBe('door-2');
    expect(targetLinks(draft)).toEqual([
      { from: { kind: 'plates', index: 0 }, to: { kind: 'hazards', index: 0 } },
      { from: { kind: 'terminals', index: 0 }, to: { kind: 'doors', index: 0 } },
    ]);
  });

  it('updates entries and level fields, removing a field set to undefined', () => {
    const draft = updateEntry(emptyDraft(), { kind: 'platforms', index: 0 }, (entry) => ({ ...entry, oneWay: true }));
    expect(draft.platforms?.[0].oneWay).toBe(true);
    expect(setLevelField(draft, 'killY', -12).killY).toBe(-12);
    expect('name' in setLevelField(draft, 'name', undefined)).toBe(false);
  });

  it('measures the extent of everything in the draft', () => {
    expect(draftExtent(emptyDraft())).toEqual({ min: { x: -2, y: -0.4 }, max: { x: 12, y: 1.1 } });
    expect(draftExtent({})).toBeNull();
  });
});
