import type { LevelFile, Vec2 } from '../lib/levelSchema';

/**
 * What the editor can place and select. Box kinds are the level's arrays of `{ position, size, ... }` entries; the
 * payload is a single box; the spawn and the partner are points (drawn and dragged as a dog-sized box around them).
 */

export const BOX_KINDS = [
  'platforms',
  'goals',
  'checkpoints',
  'hazards',
  'terminals',
  'launchers',
  'doors',
  'crates',
  'plates',
  'cats',
  'collectibles',
  'dialogue',
] as const;
export type BoxKind = (typeof BOX_KINDS)[number];
export type PointKind = 'spawn' | 'partner';
export type EntityKind = BoxKind | 'payload' | PointKind;

/** One selected thing. `index` is the entry's place in its array (0 for the payload and the points). */
export type Selection = { kind: EntityKind; index: number };

/** The dog's collision box (`PlayerBody::size` in cpp/src/sim/Simulation.hpp): what the spawn and partner are drawn as. */
export const DOG_SIZE: Vec2 = { x: 0.5, y: 0.8 };

/** Every kind in palette order. */
export const ENTITY_KINDS: readonly EntityKind[] = [...BOX_KINDS, 'payload', 'spawn', 'partner'];

export const isBoxKind = (kind: EntityKind): kind is BoxKind => (BOX_KINDS as readonly string[]).includes(kind);
export const isPointKind = (kind: EntityKind): kind is PointKind => kind === 'spawn' || kind === 'partner';

/** RGBA, 0-255: the palette swatch and the editor's outline for entities the game does not draw (checkpoints, dialogue). */
export type Rgba = readonly [number, number, number, number];

export type KindInfo = {
  /** Palette and inspector title. */
  label: string;
  /** One line for the palette tooltip. */
  hint: string;
  color: Rgba;
  /** Size of a new one placed with a click (a drag draws its own size). Points have none. */
  size: Vec2;
};

export const KIND_INFO: Record<EntityKind, KindInfo> = {
  platforms: { label: 'Platform', hint: 'Solid box; one-way, moving or breakable in the inspector.', color: [170, 190, 210, 255], size: { x: 2, y: 0.4 } },
  goals: { label: 'Goal', hint: 'Touching it completes the level.', color: [0, 255, 255, 170], size: { x: 1, y: 1 } },
  checkpoints: { label: 'Checkpoint', hint: 'Entering it moves the respawn point to its centre.', color: [80, 255, 140, 200], size: { x: 1, y: 1 } },
  hazards: { label: 'Hazard', hint: 'Respawns the dog; a plate or terminal can switch it off by id.', color: [255, 70, 40, 230], size: { x: 0.5, y: 0.25 } },
  terminals: { label: 'Terminal', hint: 'Volts uses it to open a door or switch off a hazard.', color: [70, 235, 120, 230], size: { x: 0.6, y: 0.8 } },
  launchers: { label: 'Launcher', hint: "Entering it sets the dog's velocity.", color: [255, 205, 40, 210], size: { x: 1, y: 0.3 } },
  doors: { label: 'Door', hint: 'Solid until a plate or terminal naming its id opens it.', color: [120, 140, 200, 255], size: { x: 0.4, y: 3 } },
  crates: { label: 'Crate', hint: 'Falls, holds plates down, breaks under a pound.', color: [160, 110, 60, 255], size: { x: 0.8, y: 0.8 } },
  plates: { label: 'Plate', hint: 'Pressed by Bolts or a crate: opens its target.', color: [200, 90, 60, 255], size: { x: 1, y: 0.2 } },
  cats: { label: 'Cat', hint: 'Patrols, pounces at a dog it sees; a pound stuns it.', color: [150, 110, 200, 255], size: { x: 0.75, y: 0.5 } },
  collectibles: { label: 'Collectible', hint: 'Counted in the mission results.', color: [255, 230, 90, 255], size: { x: 0.5, y: 0.5 } },
  dialogue: { label: 'Dialogue', hint: 'Shows a line the first time the driven dog enters it.', color: [255, 255, 255, 180], size: { x: 2, y: 2 } },
  payload: { label: 'Payload', hint: 'The package: goals need it carried.', color: [215, 155, 70, 255], size: { x: 0.5, y: 0.5 } },
  spawn: { label: 'Spawn', hint: 'Where Bolts starts.', color: [0, 170, 255, 255], size: DOG_SIZE },
  partner: { label: 'Partner', hint: 'Volts starts here (a two-dog level).', color: [255, 120, 220, 255], size: DOG_SIZE },
};

/** Kinds whose entries carry an `id` that plates and terminals name in `target` (one namespace). */
export const ID_KINDS = ['doors', 'hazards'] as const;
/** Kinds whose entries carry a `target`. */
export const TARGET_KINDS = ['plates', 'terminals'] as const;

/** The level's array for a box kind, typed loosely: entries are plain JSON objects with a position and a size. */
export type BoxEntry = { position: Vec2; size: Vec2 } & Record<string, unknown>;

export const entriesOf = (draft: LevelFile, kind: BoxKind): BoxEntry[] => (draft[kind] as BoxEntry[] | undefined) ?? [];
