import type { Platform } from '../wasm/loader';
import {
  LevelSchema,
  parseLenient,
  type BackgroundLayerEntry,
  type CoreLevel,
  type DecorEntry,
  type LevelFile,
  type Vec2,
} from './levelSchema';

/**
 * Level JSON → typed level data. Lenient: the format is `LevelSchema` (levelSchema.ts), read with `parseLenient`, so
 * a malformed entry is dropped and a malformed optional value falls back to its default (the validator in
 * levelValidator.ts is what reports problems). Pure, so it is unit-testable without WebGL or WASM.
 */

export type {
  CatPatrol,
  CoreCat,
  CoreDoor,
  CoreHazard,
  CoreLauncher,
  CoreLevel,
  CorePlate,
  CorePlatform,
  CoreTerminal,
  HazardPatrol,
  PlatformPatrol,
  Vec2,
} from './levelSchema';

export const BACKGROUND_URL = './background.webp';

export type JsonRecord = Record<string, unknown>;

export type ParallaxBackgroundConfig = {
  mode: 'parallax';
  image: string;
  scrollFactorX: number;
  scrollFactorY: number;
  scale: number;
  offsetY: number;
};

export type WorldBackgroundConfig = {
  mode: 'world';
  image: string;
  position: Vec2;
  size: Vec2;
  parallaxX: number;
  parallaxY: number;
};

export type BackgroundLayerConfig = ParallaxBackgroundConfig | WorldBackgroundConfig;

/** The three draw layers; the level format's `far` and `front` are aliases of `distant` and `foreground`. */
export type DecorLayerName = 'distant' | 'mid' | 'foreground';

export type DecorConfig = {
  image: string;
  position: Vec2;
  size: Vec2 | null;
  layer: DecorLayerName;
  parallaxX: number;
  parallaxY: number;
  offsetY: number;
  uv: [number, number, number, number] | null;
};

/** A dialogue box's line, index-aligned with `CoreLevel.dialogue` (the simulation reports which box by index). */
export type DialogueLine = { text: string; speaker: string };

export type LevelData = {
  coreLevel: CoreLevel;
  backgroundLayers: BackgroundLayerConfig[];
  decor: DecorConfig[];
  platformVisualFlags: boolean[];
  dialogue: DialogueLine[];
};

/**
 * The id a legacy `disablesHazard` index gives its hazard when that hazard has none (kept hazards, so the index means
 * what it always meant). An author id cannot start with "#" by accident.
 */
export const legacyHazardId = (index: number): string => `#hazard-${index}`;

export const DEFAULT_BACKGROUND_LAYER: ParallaxBackgroundConfig = {
  mode: 'parallax',
  image: BACKGROUND_URL,
  scrollFactorX: 0.4,
  scrollFactorY: 0.0,
  scale: 1.0,
  offsetY: 0.0,
};

export const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null;

/** The level as the format reads it: invalid entries dropped, invalid optional values left out. */
const parseLevel = (level: unknown): LevelFile | undefined => parseLenient(LevelSchema, level) as LevelFile | undefined;

/** Level `bounds` as a rectangle, or null when absent or inverted. */
const boundsRect = (level: LevelFile): { min: Vec2; max: Vec2 } | null => {
  const bounds = level.bounds;
  if (!bounds || bounds.max.x <= bounds.min.x || bounds.max.y <= bounds.min.y) return null;
  return bounds;
};

/**
 * World-mode layer. `position`/`size` are optional: a missing `size` fits the level bounds width
 * (height follows the image aspect once the texture is known, see `loadBackgroundLayers`), and a
 * missing `position` centres on the bounds. Returns null (layer skipped) when it cannot be placed.
 */
const worldBackground = (layer: BackgroundLayerEntry, image: string, level: LevelFile): WorldBackgroundConfig | null => {
  const bounds = boundsRect(level);
  const explicitSize = layer.size;
  const size = explicitSize && explicitSize.x > 0 && explicitSize.y > 0
    ? explicitSize
    : (bounds ? { x: bounds.max.x - bounds.min.x, y: 0 } : null); // y = 0 -> derive from image aspect
  const position = layer.position ?? (bounds
    ? { x: (bounds.min.x + bounds.max.x) / 2, y: (bounds.min.y + bounds.max.y) / 2 }
    : null);
  if (!size || !position) return null;
  return { mode: 'world', image, position, size, parallaxX: layer.parallaxX ?? 1.0, parallaxY: layer.parallaxY ?? 1.0 };
};

const backgroundLayerConfigs = (level: LevelFile | undefined): BackgroundLayerConfig[] => {
  if (!level?.backgroundLayers) return [DEFAULT_BACKGROUND_LAYER];
  const parsed: BackgroundLayerConfig[] = [];
  for (const layer of level.backgroundLayers) {
    const image = layer.image.trim();
    if (layer.mode === 'world') {
      const world = worldBackground(layer, image, level);
      if (world) parsed.push(world);
      continue;
    }
    parsed.push({
      mode: 'parallax',
      image,
      scrollFactorX: layer.scrollFactorX ?? DEFAULT_BACKGROUND_LAYER.scrollFactorX,
      scrollFactorY: layer.scrollFactorY ?? DEFAULT_BACKGROUND_LAYER.scrollFactorY,
      scale: Math.max(0.01, layer.scale ?? DEFAULT_BACKGROUND_LAYER.scale),
      offsetY: layer.offsetY ?? DEFAULT_BACKGROUND_LAYER.offsetY,
    });
  }
  return parsed.length > 0 ? parsed : [DEFAULT_BACKGROUND_LAYER];
};

export const extractBackgroundLayerConfigs = (level: unknown): BackgroundLayerConfig[] => backgroundLayerConfigs(parseLevel(level));

const DECOR_LAYER_NAMES: Record<NonNullable<DecorEntry['layer']>, DecorLayerName> = {
  distant: 'distant',
  far: 'distant',
  mid: 'mid',
  foreground: 'foreground',
  front: 'foreground',
};

const decorConfigs = (level: LevelFile | undefined): DecorConfig[] => {
  const parsed: DecorConfig[] = [];
  for (const item of level?.decor ?? []) {
    // `image` wins whenever it is a string, even a blank one; `texture` is only its fallback.
    const image = (item.image ?? item.texture ?? '').trim();
    if (!image) continue;
    const parallaxScalar = item.parallaxFactor ?? item.parallax ?? 1.0;
    parsed.push({
      image,
      position: item.position,
      size: item.size ?? null,
      layer: item.layer ? DECOR_LAYER_NAMES[item.layer] : 'mid',
      parallaxX: item.parallaxX ?? item.scrollFactorX ?? parallaxScalar,
      parallaxY: item.parallaxY ?? item.scrollFactorY ?? parallaxScalar,
      offsetY: item.offsetY ?? 0.0,
      uv: (item.uv as DecorConfig['uv'] | undefined) ?? null,
    });
  }
  return parsed;
};

export const extractDecorConfigs = (level: unknown): DecorConfig[] => decorConfigs(parseLevel(level));

/**
 * The platforms of `defaultLevel()` in cpp/src/Game.cpp, which a new `Game` holds until the first `loadLevel`, and
 * the fallback for a level with no valid platforms. Keep the two lists the same: the renderer draws this one while
 * the simulation collides with that one.
 */
export const DEFAULT_PLATFORMS: readonly Platform[] = [
  { position: { x: -12.25, y: -2.0 }, size: { x: 110.0, y: 0.2 } },
  { position: { x: 0.0, y: -0.8 }, size: { x: 2.0, y: 0.2 } },
  { position: { x: 2.0, y: -0.6 }, size: { x: 1.0, y: 0.2 } },
  { position: { x: 4.0, y: -0.4 }, size: { x: 1.0, y: 0.2 } },
  { position: { x: 6.0, y: -0.2 }, size: { x: 1.5, y: 0.2 } },
  { position: { x: 8.0, y: 0.2 }, size: { x: 1.0, y: 0.2 } },
  { position: { x: 10.0, y: 0.6 }, size: { x: 1.0, y: 0.2 } },
];

export const normalizeLevelData = (level: unknown): LevelData => {
  const fallbackPlatforms = DEFAULT_PLATFORMS.map((p) => ({ position: { ...p.position }, size: { ...p.size } }));
  const parsed = parseLevel(level);
  if (!parsed) {
    return {
      coreLevel: { platforms: fallbackPlatforms },
      backgroundLayers: [DEFAULT_BACKGROUND_LAYER],
      decor: [],
      platformVisualFlags: fallbackPlatforms.map(() => true),
      dialogue: [],
    };
  }

  const coreLevel: CoreLevel = { platforms: [] };
  if (parsed.name !== undefined) coreLevel.name = parsed.name;
  if (parsed.description !== undefined) coreLevel.description = parsed.description;
  if (parsed.spawn) coreLevel.spawn = parsed.spawn;
  if (parsed.bounds) coreLevel.bounds = parsed.bounds;
  if (parsed.killY !== undefined) coreLevel.killY = parsed.killY;
  if (parsed.camera && Object.keys(parsed.camera).length > 0) coreLevel.camera = parsed.camera;

  // Only the fields C++ reads cross the boundary (no `label`, `visual`, or `oneWay: false`).
  const platforms = (parsed.platforms ?? []).map(({ position, size, oneWay, breakable, patrol }) => ({
    position,
    size,
    ...(oneWay === true ? { oneWay } : {}),
    ...(breakable === true ? { breakable } : {}),
    ...(patrol ? { patrol } : {}),
  }));
  coreLevel.platforms = platforms.length > 0 ? platforms : fallbackPlatforms;
  const box = ({ position, size }: { position: Vec2; size: Vec2 }) => ({ position, size });
  const nonEmpty = <T>(items: T[] | undefined) => (items && items.length > 0 ? items : undefined);

  const goals = nonEmpty(parsed.goals?.map(box));
  if (goals) coreLevel.goals = goals;
  const checkpoints = nonEmpty(parsed.checkpoints?.map(box));
  if (checkpoints) coreLevel.checkpoints = checkpoints;
  const hazards = nonEmpty(
    parsed.hazards?.map((hazard) => ({
      ...box(hazard),
      ...(hazard.id !== undefined ? { id: hazard.id } : {}),
      ...(hazard.patrol ? { patrol: hazard.patrol } : {}),
    })),
  );
  if (parsed.payload) coreLevel.payload = box(parsed.payload);
  // Targets are ids. A legacy `disablesHazard` index (when there is no `target`) names that hazard's id, giving the
  // hazard one if it has none; an index past the hazards targets nothing.
  const terminals = nonEmpty(
    parsed.terminals?.map((terminal) => {
      let target = terminal.target;
      if (target === undefined && terminal.disablesHazard !== undefined) {
        const hazard = hazards?.[terminal.disablesHazard];
        if (hazard) target = hazard.id ??= legacyHazardId(terminal.disablesHazard);
      }
      return { ...box(terminal), ...(target !== undefined ? { target } : {}) };
    }),
  );
  if (hazards) coreLevel.hazards = hazards;
  if (terminals) coreLevel.terminals = terminals;
  const launchers = nonEmpty(parsed.launchers?.map((launcher) => ({ ...box(launcher), velocity: launcher.velocity })));
  if (launchers) coreLevel.launchers = launchers;
  if (parsed.partner) coreLevel.partner = parsed.partner;
  const doors = nonEmpty(parsed.doors?.map((door) => ({ id: door.id, ...box(door) })));
  if (doors) coreLevel.doors = doors;
  const crates = nonEmpty(parsed.crates?.map(box));
  if (crates) coreLevel.crates = crates;
  const plates = nonEmpty(
    parsed.plates?.map((plate) => ({ ...box(plate), target: plate.target, ...(plate.latch === true ? { latch: true as const } : {}) })),
  );
  if (plates) coreLevel.plates = plates;
  const cats = nonEmpty(
    parsed.cats?.map((cat) => ({
      ...box(cat),
      ...(cat.patrol ? { patrol: cat.patrol } : {}),
      ...(cat.faceLeft === true ? { faceLeft: true as const } : {}),
    })),
  );
  if (cats) coreLevel.cats = cats;
  const collectibles = nonEmpty(parsed.collectibles?.map(box));
  if (collectibles) coreLevel.collectibles = collectibles;
  const dialogue = parsed.dialogue ?? [];
  if (dialogue.length > 0) coreLevel.dialogue = dialogue.map(box);

  return {
    coreLevel,
    backgroundLayers: backgroundLayerConfigs(parsed),
    decor: decorConfigs(parsed),
    platformVisualFlags: platforms.length > 0 ? (parsed.platforms ?? []).map((platform) => platform.visual ?? true) : fallbackPlatforms.map(() => true),
    dialogue: dialogue.map(({ text, speaker }) => ({ text: text.trim(), speaker: speaker?.trim() ?? '' })),
  };
};
