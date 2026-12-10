import { LevelSchema, parseLenient, type LevelFile, type Vec2 } from '../lib/levelSchema';
import { validateLevel, type LevelIssue } from '../lib/levelValidator';
import {
  BOX_KINDS,
  DOG_SIZE,
  ENTITY_KINDS,
  entriesOf,
  isBoxKind,
  KIND_INFO,
  type BoxEntry,
  type BoxKind,
  type EntityKind,
  type Selection,
} from './kinds';

/**
 * The editor's document: a draft level in the level format itself (`LevelFile`, the shape `LevelSchema` defines), so
 * what is exported is what is edited, with no second serializer. Every operation here is pure and returns a new draft
 * (unchanged parts are shared), which is what makes undo a list of drafts.
 */

export type Box = { position: Vec2; size: Vec2 };

/** Coordinates are kept to 1e-4 so float noise from drags and snapping never reaches the file. */
export const round = (n: number): number => Math.round(n * 10000) / 10000 + 0;
const roundVec = (p: Vec2): Vec2 => ({ x: round(p.x), y: round(p.y) });

/** A small level to start from: a floor, the spawn on it, a goal at the far end. */
export const emptyDraft = (): LevelFile => ({
  name: 'Untitled level',
  spawn: { x: 0, y: 0.5 },
  bounds: { min: { x: -4, y: -4 }, max: { x: 30, y: 8 } },
  platforms: [{ position: { x: 5, y: -0.2 }, size: { x: 14, y: 0.4 } }],
  goals: [{ position: { x: 11, y: 0.6 }, size: { x: 1, y: 1 } }],
});

/**
 * Read any JSON as a draft: the level as the loader reads it (`parseLenient`: an invalid entry is dropped, an invalid
 * optional value left out), with a legacy terminal `disablesHazard` index turned into a `target` id, as the loader does.
 * `issues` are the validator's findings on the JSON as given (what the draft dropped).
 */
export const openDraft = (json: unknown): { draft: LevelFile; issues: LevelIssue[] } => {
  const issues = validateLevel(json);
  const parsed = parseLenient(LevelSchema, json) as LevelFile | undefined;
  return { draft: migrateLegacyTargets(parsed ?? emptyDraft()), issues };
};

const migrateLegacyTargets = (draft: LevelFile): LevelFile => {
  if (!draft.terminals?.some((terminal) => terminal.target === undefined && terminal.disablesHazard !== undefined)) return draft;
  let next: LevelFile = { ...draft, hazards: draft.hazards?.map((hazard) => ({ ...hazard })) };
  const terminals = (draft.terminals ?? []).map((terminal) => {
    const { disablesHazard, ...rest } = terminal;
    if (rest.target !== undefined || disablesHazard === undefined) return rest;
    const hazard = next.hazards?.[disablesHazard];
    if (!hazard) return rest;
    if (hazard.id === undefined) hazard.id = uniqueId(next, 'hazard');
    return { ...rest, target: hazard.id };
  });
  next = { ...next, terminals };
  return next;
};

// --- reading -----------------------------------------------------------------------------------------------------------

/** The box of a selection (a point is a dog-sized box around it), or null when it is not in the draft. */
export const entityBox = (draft: LevelFile, selection: Selection): Box | null => {
  const { kind, index } = selection;
  if (isBoxKind(kind)) {
    const entry = entriesOf(draft, kind)[index];
    return entry ? { position: entry.position, size: entry.size } : null;
  }
  if (kind === 'payload') return draft.payload ? { position: draft.payload.position, size: draft.payload.size } : null;
  const point = draft[kind];
  return point ? { position: point, size: DOG_SIZE } : null;
};

export const selectionExists = (draft: LevelFile, selection: Selection | null): selection is Selection =>
  selection !== null && entityBox(draft, selection) !== null;

/** The entry object behind a selection (null for points and missing entries). */
export const entryOf = (draft: LevelFile, selection: Selection): BoxEntry | null => {
  if (isBoxKind(selection.kind)) return entriesOf(draft, selection.kind)[selection.index] ?? null;
  if (selection.kind === 'payload') return (draft.payload as BoxEntry | undefined) ?? null;
  return null;
};

/** Every door and hazard id, doors first (the order the simulation resolves them in). */
export const targetIds = (draft: LevelFile): string[] => {
  const ids: string[] = [];
  for (const door of draft.doors ?? []) if (!ids.includes(door.id)) ids.push(door.id);
  for (const hazard of draft.hazards ?? []) if (hazard.id !== undefined && !ids.includes(hazard.id)) ids.push(hazard.id);
  return ids;
};

/** `base-1`, `base-2`, ...: the first id no door or hazard uses. */
export const uniqueId = (draft: LevelFile, base: string): string => {
  const used = new Set(targetIds(draft));
  for (let n = 1; ; n++) {
    const id = `${base}-${n}`;
    if (!used.has(id)) return id;
  }
};

/** The selection a validator path points at (`platforms[3].size.y` → platform 3), or null. */
export const selectionForPath = (path: string): Selection | null => {
  const match = /^([A-Za-z]+)(?:\[(\d+)\])?/.exec(path);
  if (!match) return null;
  const kind = match[1] as EntityKind;
  if (!ENTITY_KINDS.includes(kind)) return null;
  if (isBoxKind(kind)) return match[2] === undefined ? null : { kind, index: Number(match[2]) };
  return { kind, index: 0 };
};

/** Plates and terminals with the door or hazard they name: the links the editor draws. */
export type Link = { from: Selection; to: Selection };

export const targetLinks = (draft: LevelFile): Link[] => {
  const owners = new Map<string, Selection>();
  (draft.doors ?? []).forEach((door, index) => { if (!owners.has(door.id)) owners.set(door.id, { kind: 'doors', index }); });
  (draft.hazards ?? []).forEach((hazard, index) => {
    if (hazard.id !== undefined && !owners.has(hazard.id)) owners.set(hazard.id, { kind: 'hazards', index });
  });
  const links: Link[] = [];
  for (const kind of ['plates', 'terminals'] as const) {
    entriesOf(draft, kind).forEach((entry, index) => {
      const to = typeof entry.target === 'string' ? owners.get(entry.target) : undefined;
      if (to) links.push({ from: { kind, index }, to });
    });
  }
  return links;
};

// --- patrols -----------------------------------------------------------------------------------------------------------

export type PatrolEnd = 0 | 1;

/** The two ends of a selection's patrol path, or null when it has none. Hazards and cats patrol x at their own y. */
export const patrolEnds = (draft: LevelFile, selection: Selection): [Vec2, Vec2] | null => {
  const entry = entryOf(draft, selection);
  const patrol = entry?.patrol as Record<string, number> | undefined;
  if (!entry || !patrol) return null;
  if (selection.kind === 'platforms') return [{ x: patrol.x0, y: patrol.y0 }, { x: patrol.x1, y: patrol.y1 }];
  if (selection.kind === 'hazards' || selection.kind === 'cats') {
    return [{ x: patrol.x0, y: entry.position.y }, { x: patrol.x1, y: entry.position.y }];
  }
  return null;
};

/** Kinds that can patrol. */
export const PATROL_KINDS: readonly EntityKind[] = ['platforms', 'hazards', 'cats'];

/** A patrol for an entry that has none: two units either side of it (platforms move along x). */
export const defaultPatrol = (kind: EntityKind, position: Vec2): Record<string, number> =>
  kind === 'platforms'
    ? { x0: round(position.x - 2), y0: position.y, x1: round(position.x + 2), y1: position.y, speed: 1.5 }
    : { x0: round(position.x - 2), x1: round(position.x + 2), speed: kind === 'cats' ? 1.2 : 1.5 };

/**
 * Replace an entry's patrol. A moving platform's centre is put back on its path (the point nearest where it was), since
 * the simulation starts it there anyway and the validator warns about a centre off the path.
 */
export const setPatrol = (draft: LevelFile, selection: Selection, patrol: Record<string, number>): LevelFile =>
  updateEntry(draft, selection, (entry) => {
    const next = { ...entry, patrol };
    if (selection.kind !== 'platforms' || !entry.position) return next;
    const { x0, y0, x1, y1 } = patrol;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lengthSq = dx * dx + dy * dy;
    if (!(lengthSq > 0)) return next;
    const p = entry.position;
    const t = Math.min(1, Math.max(0, ((p.x - x0) * dx + (p.y - y0) * dy) / lengthSq));
    const position = { x: round(x0 + dx * t), y: round(y0 + dy * t) };
    return position.x === p.x && position.y === p.y ? next : { ...next, position };
  });

export const setPatrolEnd = (draft: LevelFile, selection: Selection, end: PatrolEnd, point: Vec2): LevelFile => {
  const patrol = entryOf(draft, selection)?.patrol as Record<string, number> | undefined;
  if (!patrol) return draft;
  const next = { ...patrol, [`x${end}`]: round(point.x) };
  if (selection.kind === 'platforms') next[`y${end}`] = round(point.y);
  return setPatrol(draft, selection, next);
};

// --- editing -----------------------------------------------------------------------------------------------------------

/** Replace a box kind's array (an empty one is left out of the file). */
const withEntries = (draft: LevelFile, kind: BoxKind, entries: BoxEntry[]): LevelFile => {
  const next = { ...draft } as Record<string, unknown>;
  if (entries.length > 0) next[kind] = entries; else delete next[kind];
  return next as LevelFile;
};

/** Change one entry (a box kind's entry or the payload). Points are changed with `moveEntity`. */
export const updateEntry = (draft: LevelFile, selection: Selection, change: (entry: BoxEntry) => BoxEntry): LevelFile => {
  const { kind, index } = selection;
  if (isBoxKind(kind)) {
    const entries = entriesOf(draft, kind);
    const entry = entries[index];
    if (!entry) return draft;
    const changed = change(entry);
    if (changed === entry) return draft;
    const next = entries.slice();
    next[index] = changed;
    return withEntries(draft, kind, next);
  }
  if (kind === 'payload' && draft.payload) {
    const changed = change(draft.payload as BoxEntry);
    return changed === draft.payload ? draft : { ...draft, payload: changed as LevelFile['payload'] };
  }
  return draft;
};

/** Set a level-wide field; `undefined` removes it. */
export const setLevelField = <K extends keyof LevelFile>(draft: LevelFile, key: K, value: LevelFile[K] | undefined): LevelFile => {
  const next = { ...draft };
  if (value === undefined) delete next[key]; else next[key] = value;
  return next;
};

/** What a new entry of `kind` starts with besides its box. */
const newEntryFields = (draft: LevelFile, kind: BoxKind, position: Vec2): Record<string, unknown> => {
  switch (kind) {
    case 'terminals': {
      const target = targetIds(draft)[0];
      return target !== undefined ? { target } : {};
    }
    case 'plates':
      return { target: targetIds(draft)[0] ?? uniqueId(draft, 'door') };
    case 'doors':
      return { id: uniqueId(draft, 'door') };
    case 'launchers':
      return { velocity: { x: 0, y: 12 } };
    case 'cats':
      return { patrol: defaultPatrol('cats', position) };
    case 'dialogue':
      return { text: 'New line' };
    default:
      return {};
  }
};

/**
 * Put a new `kind` at `box` (a box kind is appended; the payload, spawn and partner are set, replacing any). Returns
 * the draft and the new entry's selection.
 */
export const addEntity = (draft: LevelFile, kind: EntityKind, box: Box): { draft: LevelFile; selection: Selection } => {
  const position = roundVec(box.position);
  const size = roundVec(box.size);
  if (isBoxKind(kind)) {
    const entries = entriesOf(draft, kind);
    const entry = { position, size, ...newEntryFields(draft, kind, position) } as BoxEntry;
    return { draft: withEntries(draft, kind, [...entries, entry]), selection: { kind, index: entries.length } };
  }
  if (kind === 'payload') return { draft: { ...draft, payload: { position, size } }, selection: { kind, index: 0 } };
  return { draft: { ...draft, [kind]: position }, selection: { kind, index: 0 } };
};

/** A click-placed entity: the kind's default size, centred on `at`. */
export const addEntityAt = (draft: LevelFile, kind: EntityKind, at: Vec2) =>
  addEntity(draft, kind, { position: at, size: KIND_INFO[kind].size });

/** Move a selection's centre to `position`. A patrol moves along with its entity. */
export const moveEntity = (draft: LevelFile, selection: Selection, position: Vec2): LevelFile => {
  const target = roundVec(position);
  const { kind } = selection;
  if (kind === 'spawn' || kind === 'partner') return draft[kind] ? { ...draft, [kind]: target } : draft;
  return updateEntry(draft, selection, (entry) => {
    const dx = target.x - entry.position.x;
    const dy = target.y - entry.position.y;
    if (dx === 0 && dy === 0) return entry;
    const moved: BoxEntry = { ...entry, position: target };
    const patrol = entry.patrol as Record<string, number> | undefined;
    if (patrol) {
      moved.patrol = kind === 'platforms'
        ? { ...patrol, x0: round(patrol.x0 + dx), y0: round(patrol.y0 + dy), x1: round(patrol.x1 + dx), y1: round(patrol.y1 + dy) }
        : { ...patrol, x0: round(patrol.x0 + dx), x1: round(patrol.x1 + dx) };
    }
    return moved;
  });
};

/** Set a box selection's centre and size (points have no size and are only moved). */
export const setEntityBox = (draft: LevelFile, selection: Selection, box: Box): LevelFile => {
  if (selection.kind === 'spawn' || selection.kind === 'partner') return moveEntity(draft, selection, box.position);
  const position = roundVec(box.position);
  const size = roundVec(box.size);
  return updateEntry(draft, selection, (entry) => ({ ...entry, position, size }));
};

export const removeEntity = (draft: LevelFile, selection: Selection): LevelFile => {
  const { kind, index } = selection;
  if (isBoxKind(kind)) {
    const entries = entriesOf(draft, kind);
    if (!entries[index]) return draft;
    return withEntries(draft, kind, entries.filter((_, i) => i !== index));
  }
  return setLevelField(draft, kind, undefined);
};

/** A copy of a box entry `offset` away (a fresh id for a door or hazard that has one). */
export const duplicateEntity = (draft: LevelFile, selection: Selection, offset: Vec2): { draft: LevelFile; selection: Selection } | null => {
  const { kind } = selection;
  if (!isBoxKind(kind)) return null;
  const entry = entriesOf(draft, kind)[selection.index];
  if (!entry) return null;
  const copy: BoxEntry = structuredClone(entry);
  if (typeof copy.id === 'string') copy.id = uniqueId(draft, kind === 'doors' ? 'door' : 'hazard');
  const added = withEntries(draft, kind, [...entriesOf(draft, kind), copy]);
  const index = entriesOf(added, kind).length - 1;
  const moved = moveEntity(added, { kind, index }, { x: entry.position.x + offset.x, y: entry.position.y + offset.y });
  return { draft: moved, selection: { kind, index } };
};

/**
 * Rename a door's or hazard's id, and every plate and terminal that named the old one with it. An empty id is only
 * allowed on a hazard (it removes the id; the plates naming it are left as they were).
 */
export const renameId = (draft: LevelFile, selection: Selection, id: string): LevelFile => {
  if (selection.kind !== 'doors' && selection.kind !== 'hazards') return draft;
  const entry = entryOf(draft, selection);
  if (!entry) return draft;
  const trimmed = id.trim();
  if (trimmed === '' && selection.kind === 'doors') return draft;
  const previous = typeof entry.id === 'string' ? entry.id : undefined;
  if (previous === trimmed) return draft;
  let next = updateEntry(draft, selection, (current) => {
    const { id: _old, ...rest } = current;
    return (trimmed === '' ? rest : { ...rest, id: trimmed }) as BoxEntry;
  });
  if (previous !== undefined && trimmed !== '') {
    for (const kind of ['plates', 'terminals'] as const) {
      const entries = entriesOf(next, kind);
      if (!entries.some((e) => e.target === previous)) continue;
      next = withEntries(next, kind, entries.map((e) => (e.target === previous ? { ...e, target: trimmed } : e)));
    }
  }
  return next;
};

/** How many entries the draft has, by kind (the palette shows them). */
export const entityCounts = (draft: LevelFile): Record<EntityKind, number> => {
  const counts = {} as Record<EntityKind, number>;
  for (const kind of BOX_KINDS) counts[kind] = entriesOf(draft, kind).length;
  counts.payload = draft.payload ? 1 : 0;
  counts.spawn = draft.spawn ? 1 : 0;
  counts.partner = draft.partner ? 1 : 0;
  return counts;
};

/** The rectangle around every entity in the draft (null when there are none): what "fit" frames. */
export const draftExtent = (draft: LevelFile): { min: Vec2; max: Vec2 } | null => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (box: Box) => {
    minX = Math.min(minX, box.position.x - box.size.x / 2);
    maxX = Math.max(maxX, box.position.x + box.size.x / 2);
    minY = Math.min(minY, box.position.y - box.size.y / 2);
    maxY = Math.max(maxY, box.position.y + box.size.y / 2);
  };
  for (const kind of ENTITY_KINDS) {
    if (isBoxKind(kind)) {
      for (const entry of entriesOf(draft, kind)) add(entry);
    } else {
      const box = entityBox(draft, { kind, index: 0 });
      if (box) add(box);
    }
  }
  return Number.isFinite(minX) ? { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } } : null;
};
