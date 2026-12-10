import * as v from 'valibot';

/**
 * The level JSON format (`public/levels/*.json`), defined once.
 *
 * Everything that reads a level derives from these schemas:
 * - the TypeScript types (`LevelFile` and the `Core*` types below) are inferred from them;
 * - `normalizeLevelData` (levelData.ts) parses them leniently (`parseLenient`): a bad entry is dropped, a bad optional
 *   value falls back to its default, so a broken level still boots;
 * - `validateLevel` (levelValidator.ts) walks them (`check`) and reports every value the loader dropped or
 *   defaulted, using the hints attached here; cross-field checks are its own rules;
 * - `public/levels/level.schema.json` (scripts/gen-level-schema.ts) is generated from them, so editors autocomplete
 *   and check level files (each shipped level points at it with `"$schema"`).
 *
 * Field order is meaningful: it is the order the validator reports in, and the order of the "one of: ..." list for an
 * unknown key.
 */

export type Severity = 'error' | 'warning';

/** What the validator says when a value does not match its schema. Children inherit `severity` and `effect`. */
export type Hint = {
  /** "expected ..." text for a value of the wrong type or shape. Default: by schema type (`finite number`, ...). */
  expected?: string;
  severity?: Severity;
  /** What the loader does about it, e.g. "entry skipped". */
  effect?: string;
  /** Effect handed to the entries of this object instead of `effect` (a patrol: "patrol ignored, ..."). */
  entriesEffect?: string;
  /** Reported when an optional value is absent (most optional values are silent when absent). */
  missing?: { severity: Severity; expected?: string; effect: string };
  /** Arrays: reported when present but empty. */
  empty?: { severity: Severity; expected?: string; effect: string };
  /** false: the walker leaves this value to a validator rule (it still counts as a known key). */
  check?: false;
  /** Objects: false to leave extra keys unreported (an `{x, y}` vector). */
  unknownKeys?: false;
};

/** `schema` with a validator hint attached (metadata only: the value and its inferred type are unchanged). */
const withHint = <T extends v.GenericSchema>(schema: T, value: Hint) =>
  v.pipe(schema, v.metadata<v.InferOutput<T>, { readonly hint: Hint }>({ hint: value }));

/** The hint attached to a schema, if any. */
export const getHint = (schema: v.GenericSchema): Hint | undefined =>
  (v.getMetadata(schema as Parameters<typeof v.getMetadata>[0]) as { hint?: Hint }).hint;

// --- building blocks -------------------------------------------------------------------------------------------------

const finite = (description: string) => v.pipe(v.number(), v.finite(), v.description(description));

export const Vec2Schema = withHint(
  v.object({
    x: finite('World units, +x is right.'),
    y: finite('World units, +y is up.'),
  }),
  { expected: '{ "x": number, "y": number }', unknownKeys: false },
);
export type Vec2 = v.InferOutput<typeof Vec2Schema>;

const vec2 = (description: string) => v.pipe(Vec2Schema, v.description(description));
const position = vec2('Centre of the box, world units.');
const size = vec2('Full width and height, world units.');
const label = v.optional(v.pipe(v.unknown(), v.description('Free-form note for authors; ignored by the game.')));

const BOX_ITEM = 'object { position, size }';

/** A door or hazard name that plates and terminals refer to in their `target`. */
const IdSchema = v.pipe(
  v.string(),
  v.check((value) => value.trim() !== ''),
  v.description('A name for this entry; plates and terminals name it in `target`. Doors and hazards share one namespace.'),
);
const targetId = (description: string) =>
  withHint(v.pipe(v.string(), v.check((value) => value.trim() !== ''), v.description(description)), {
    expected: 'non-empty id of a door or hazard',
  });
const entryHint = (expected: string): Hint => ({ expected, severity: 'error', effect: 'entry skipped' });

// Optional value whose invalid form is a warning with `effect` (the loader then uses its default).
const optionalNumber = (description: string, effect: string) =>
  withHint(v.optional(finite(description)), { severity: 'warning', effect });

const ImagePath = withHint(
  v.pipe(
    v.string(),
    v.check((value) => value.trim() !== ''),
    v.description(
      'Image URL relative to the page (files in public/ are served from the site root), e.g. "./background.webp".',
    ),
  ),
  { expected: 'non-empty image path string, e.g. "./background.webp"' },
);

// --- entities ----------------------------------------------------------------------------------------------------------

const PlatformPatrolSchema = withHint(
  v.pipe(
    v.object({
      x0: finite('Path start x.'),
      y0: finite('Path start y.'),
      x1: finite('Path end x.'),
      y1: finite('Path end y.'),
      speed: finite('Units per second (> 0; a negative speed uses its absolute value).'),
    }),
    v.description(
      'Makes the platform move back and forth between (x0, y0) and (x1, y1), starting at the point of the path nearest `position`.',
    ),
  ),
  {
    expected: '{ "x0", "y0", "x1", "y1", "speed": number }',
    severity: 'warning',
    effect: 'ignored, platform is static',
    entriesEffect: 'patrol ignored, platform is static',
  },
);

export const PlatformSchema = withHint(
  v.pipe(
    v.object({
      position,
      size,
      visual: withHint(
        v.optional(
          v.pipe(v.boolean(), v.description('false: collides but is not drawn (e.g. to match a painted background).')),
        ),
        { severity: 'warning', effect: 'ignored, platform is drawn' },
      ),
      oneWay: withHint(
        v.optional(v.pipe(v.boolean(), v.description('true: only the top is solid, for a body coming down onto it.'))),
        { severity: 'warning', effect: 'ignored, platform is solid on every side' },
      ),
      patrol: v.optional(PlatformPatrolSchema),
      breakable: withHint(
        v.optional(
          v.pipe(v.boolean(), v.description('true: a ground pound coming down onto it destroys it (and keeps going).')),
        ),
        { severity: 'warning', effect: 'ignored, platform cannot be broken' },
      ),
      label,
    }),
    v.description('A solid box (or a one-way, a moving or a breakable platform).'),
  ),
  entryHint(BOX_ITEM),
);

const TriggerBoxSchema = withHint(v.object({ position, size, label }), entryHint(BOX_ITEM));

const HazardPatrolSchema = withHint(
  v.pipe(
    v.object({
      x0: finite('Left end of the patrol.'),
      x1: finite('Right end of the patrol (x0 and x1 are swapped if reversed).'),
      speed: finite('Units per second (> 0; a negative speed uses its absolute value).'),
    }),
    v.description('Patrols x in [x0, x1] at a constant speed.'),
  ),
  {
    expected: '{ "x0": number, "x1": number, "speed": number }',
    severity: 'warning',
    effect: 'ignored, hazard is static',
    entriesEffect: 'patrol ignored, hazard is static',
  },
);

export const HazardSchema = withHint(
  v.pipe(
    v.object({
      id: withHint(v.optional(IdSchema), {
        expected: 'non-empty id string',
        severity: 'warning',
        effect: 'ignored, no plate or terminal can switch it off',
      }),
      position,
      size,
      patrol: v.optional(HazardPatrolSchema),
      label,
    }),
    v.description('Touching it while enabled respawns the player. A terminal or plate naming its `id` switches it off.'),
  ),
  entryHint('object { position, size, patrol? }'),
);

export const TerminalSchema = withHint(
  v.object({
    position,
    size,
    target: withHint(
      v.optional(
        v.pipe(
          v.string(),
          v.check((value) => value.trim() !== ''),
          v.description('Id of the door Volts opens, or the hazard Volts switches off, with the ability key (for good).'),
        ),
      ),
      { expected: 'non-empty id of a door or hazard', severity: 'warning', effect: 'ignored, terminal does nothing' },
    ),
    disablesHazard: withHint(
      v.optional(
        v.pipe(
          v.number(),
          v.integer(),
          v.minValue(0),
          v.description("Deprecated (use `target`): index into the level's valid hazards that Volts disables."),
        ),
      ),
      { expected: 'integer index into hazards (>= 0)', severity: 'warning', effect: 'ignored, terminal does nothing' },
    ),
    label,
  }),
  entryHint('object { position, size, target }'),
);

export const DoorSchema = withHint(
  v.pipe(
    v.object({ id: withHint(IdSchema, { expected: 'non-empty id string' }), position, size, label }),
    v.description('A solid box that opens while a plate or terminal naming its `id` is active.'),
  ),
  entryHint('object { id, position, size }'),
);

export const PlateSchema = withHint(
  v.pipe(
    v.object({
      position,
      size,
      target: targetId('Id of the door it opens, or the hazard it switches off, while pressed.'),
      latch: withHint(
        v.optional(v.pipe(v.boolean(), v.description('true: stays pressed for good after the first press.'))),
        { severity: 'warning', effect: 'ignored, the plate springs back' },
      ),
      label,
    }),
    v.description('Pressed while a crate or Bolts is on it (Volts is too light).'),
  ),
  entryHint('object { position, size, target }'),
);

const CatPatrolSchema = withHint(
  v.pipe(
    v.object({
      x0: finite('Left end of its range.'),
      x1: finite('Right end of its range (x0 and x1 are swapped if reversed).'),
      speed: finite('Pacing speed, units per second (0: it sits, and pounces in place).'),
    }),
    v.description('Paces x in [x0, x1]; a pounce never leaves that range.'),
  ),
  {
    expected: '{ "x0": number, "x1": number, "speed": number }',
    severity: 'warning',
    effect: 'ignored, the cat sits where it is',
    entriesEffect: 'patrol ignored, the cat sits where it is',
  },
);

export const CatSchema = withHint(
  v.pipe(
    v.object({
      position,
      size,
      patrol: v.optional(CatPatrolSchema),
      faceLeft: withHint(
        v.optional(v.pipe(v.boolean(), v.description('true: starts looking left (default: right).'))),
        { severity: 'warning', effect: 'ignored, the cat starts facing right' },
      ),
      label,
    }),
    v.description(
      'A space cat: pounces at a dog it sees ahead of it; touching it respawns the dog; a ground pound stuns it.',
    ),
  ),
  entryHint('object { position, size, patrol? }'),
);

export const DialogueSchema = withHint(
  v.pipe(
    v.object({
      position,
      size,
      text: withHint(
        v.pipe(v.string(), v.check((value) => value.trim() !== ''), v.description('The line shown.')),
        { expected: 'non-empty string' },
      ),
      speaker: withHint(
        v.optional(v.pipe(v.string(), v.description('Who says it, shown before the line (e.g. "Bolts").'))),
        { severity: 'warning', effect: 'ignored, the line has no speaker' },
      ),
      label,
    }),
    v.description('The first time the dog you drive enters it, its line is shown for a few seconds.'),
  ),
  entryHint('object { position, size, text }'),
);

export const LauncherSchema = withHint(
  v.pipe(
    v.object({ position, size, velocity: vec2("The player's whole velocity on entering it, units/s."), label }),
    v.description("Entering it replaces the player's velocity."),
  ),
  entryHint('object { position, size, velocity }'),
);

const PayloadSchema = withHint(
  v.pipe(
    v.object({ position, size, label }),
    v.description('The package: present, the goals only complete while it is carried.'),
  ),
  { expected: BOX_ITEM, severity: 'error', effect: 'payload ignored, goals complete on touch' },
);

// --- presentation (TypeScript only) -----------------------------------------------------------------------------------

const BACKGROUND_MODES = ['parallax', 'world'] as const;
const PARALLAX_ONLY_KEYS = ['scrollFactorX', 'scrollFactorY', 'scale', 'offsetY'] as const;
const WORLD_ONLY_KEYS = ['position', 'size', 'parallaxX', 'parallaxY'] as const;

/** Every background layer key, in reporting order. A layer uses the keys of its `mode` (see `backgroundLayerFor`). */
const backgroundLayerEntries = {
  image: ImagePath,
  mode: withHint(
    v.optional(
      v.pipe(
        v.picklist(BACKGROUND_MODES),
        v.description(
          '"parallax" (default): a screen-filling layer that scrolls with the camera. "world": an image placed in world space.',
        ),
      ),
    ),
    { expected: 'one of: parallax, world', severity: 'warning', effect: 'using "parallax"' },
  ),
  scrollFactorX: optionalNumber(
    'Parallax: horizontal scroll per camera unit (default 0.4).',
    'ignored, using default 0.4',
  ),
  scrollFactorY: optionalNumber(
    'Parallax: vertical scroll per camera unit (default 0); needs camera.followY.',
    'ignored, using default 0',
  ),
  scale: optionalNumber('Parallax: image scale (default 1, at least 0.01).', 'ignored, using default 1'),
  offsetY: optionalNumber('Parallax: vertical offset (default 0).', 'ignored, using default 0'),
  position: v.optional(vec2('World: centre of the image (default: centre of bounds).')),
  size: v.optional(vec2('World: full size of the image (default: bounds width, height from the image aspect).')),
  parallaxX: optionalNumber(
    'World: 1 (default) is locked to the world; less drifts slower than the camera.',
    'ignored, using default 1 (locked to world)',
  ),
  parallaxY: optionalNumber(
    'World: 1 (default) is locked to the world; less drifts slower than the camera.',
    'ignored, using default 1 (locked to world)',
  ),
  label,
};
export const BackgroundLayerSchema = withHint(
  v.pipe(v.object(backgroundLayerEntries), v.description('One background layer; which keys apply depends on `mode`.')),
  entryHint('object { image, ... }'),
);
export type BackgroundLayerEntry = v.InferOutput<typeof BackgroundLayerSchema>;

// The same entries without the other mode's keys (reporting order unchanged).
const layerWithout = (exclude: readonly string[]) =>
  withHint(
    v.object(Object.fromEntries(Object.entries(backgroundLayerEntries).filter(([key]) => !exclude.includes(key)))),
    entryHint('object { image, ... }'),
  );
const ParallaxLayerSchema = layerWithout(WORLD_ONLY_KEYS);
const WorldLayerSchema = layerWithout(PARALLAX_ONLY_KEYS);
/** The keys that do not apply to a layer of the other mode. */
export const BACKGROUND_MODE_ONLY_KEYS = { parallax: PARALLAX_ONLY_KEYS, world: WORLD_ONLY_KEYS } as const;

/** The schema a layer is checked against: its mode's keys (an absent or unknown mode is parallax). */
export const backgroundLayerFor = (layer: Record<string, unknown>) =>
  layer.mode === 'world' ? WorldLayerSchema : ParallaxLayerSchema;

export const DECOR_LAYERS = ['distant', 'far', 'mid', 'foreground', 'front'] as const;
const parallaxNumber = (description: string) =>
  optionalNumber(description, 'ignored, falling back to the next parallax setting or 1');

export const DecorSchema = withHint(
  v.pipe(
    v.object({
      // image / texture and uv are checked by validator rules (`check: false`): one of the two names is used, and a bad
      // uv is reported after offsetY.
      image: withHint(v.optional(v.pipe(v.string(), v.description('Image URL (non-empty). `texture` is an alias.'))), {
        check: false,
      }),
      texture: withHint(
        v.optional(v.pipe(v.string(), v.description('Alias of `image`, used when `image` is not a string.'))),
        { check: false },
      ),
      position,
      size: withHint(v.optional(vec2('Full size, world units (default: from the image).')), {
        severity: 'warning',
        effect: 'ignored, size derived from the image',
      }),
      layer: withHint(
        v.optional(
          v.pipe(
            v.picklist(DECOR_LAYERS),
            v.description(
              'Draw order: distant/far (behind platforms), mid (default, between platforms and goals), foreground/front (over everything).',
            ),
          ),
        ),
        { expected: `one of: ${DECOR_LAYERS.join(', ')}`, severity: 'warning', effect: 'using "mid"' },
      ),
      parallaxFactor: parallaxNumber('Parallax on both axes (1 = locked to the world).'),
      parallax: parallaxNumber('Alias of parallaxFactor.'),
      parallaxX: parallaxNumber('Horizontal parallax (default: parallaxFactor).'),
      parallaxY: parallaxNumber('Vertical parallax (default: parallaxFactor).'),
      scrollFactorX: parallaxNumber('Alias of parallaxX.'),
      scrollFactorY: parallaxNumber('Alias of parallaxY.'),
      uv: withHint(
        v.optional(
          v.pipe(
            v.strictTuple([finite('x'), finite('y'), finite('w'), finite('h')]),
            v.check(([, , w, h]) => w > 0 && h > 0),
            v.description('[x, y, w, h] in source-image pixels, w and h > 0 (default: the whole image).'),
          ),
        ),
        { check: false },
      ),
      offsetY: optionalNumber('Moves the item down by this many world units.', 'ignored, using default 0'),
      label,
    }),
    v.description('An image placed in the world on one of three layers.'),
  ),
  entryHint('object { image, position, ... }'),
);
export type DecorEntry = v.InferOutput<typeof DecorSchema>;

// --- the level ---------------------------------------------------------------------------------------------------------

const boxArray = <T extends v.GenericSchema>(
  item: T,
  expected: string,
  effect: string,
  description: string,
  extra: Hint = {},
) =>
  withHint(v.pipe(v.optional(v.array(item)), v.description(description)), {
    expected,
    severity: 'error',
    effect,
    ...extra,
  });

const optionalString = (description: string) =>
  withHint(v.optional(v.pipe(v.string(), v.description(description))), { severity: 'warning', effect: 'ignored' });

export const LevelSchema = withHint(
  v.pipe(
    v.object({
      name: optionalString('Shown in the HUD (C++ default: "untitled-level"; the UI falls back to the manifest name).'),
      description: optionalString('Shown under the name.'),
      author: optionalString('Shown as "by ..." (UI only).'),
      spawn: withHint(v.optional(vec2('Where the player starts (centre of its body).')), {
        severity: 'error',
        effect: 'spawn ignored, player keeps its default position',
        missing: { severity: 'warning', effect: 'player keeps its default position' },
      }),
      bounds: withHint(
        v.pipe(
          v.optional(v.object({ min: vec2('Lowest camera centre.'), max: vec2('Highest camera centre.') })),
          v.description(
            'Clamps the camera centre. Also the default kill plane (8 units under min.y) and the world-layer fallback rectangle.',
          ),
        ),
        {
          expected: '{ "min": {x, y}, "max": {x, y} }',
          severity: 'error',
          effect: 'bounds ignored, camera is unclamped',
        },
      ),
      killY: optionalNumber(
        'World y of the kill plane: a player wholly below it respawns. Default: 8 under bounds.min.y, else under the lowest platform.',
        'ignored, derived from bounds or the lowest platform',
      ),
      camera: withHint(
        v.optional(
          v.object({
            followY: v.optional(
              v.pipe(
                v.boolean(),
                v.description('true: the camera also follows the player vertically (default false).'),
              ),
            ),
            verticalDeadzone: optionalNumber(
              'With followY: vertical slack before the camera moves (default 0.75, at least 0).',
              'ignored, using default 0.75',
            ),
            lookAheadY: optionalNumber(
              'With followY: how far the camera leads a rise or fall (default 0.8).',
              'ignored, using default 0.8',
            ),
          }),
        ),
        {
          expected: 'object with followY / verticalDeadzone / lookAheadY',
          severity: 'warning',
          effect: 'ignored, camera follows X only',
        },
      ),
      platforms: boxArray(
        PlatformSchema,
        'non-empty array of { position, size }',
        'built-in fallback platforms loaded',
        'Solid boxes, in resolve order. Missing, empty or all invalid: a built-in fallback set is loaded.',
        {
          missing: { severity: 'error', effect: 'built-in fallback platforms loaded' },
          empty: { severity: 'error', effect: 'built-in fallback platforms loaded' },
        },
      ),
      goals: boxArray(
        TriggerBoxSchema,
        'array of { position, size }',
        'goals ignored',
        'Touching one completes the level.',
        {
          missing: { severity: 'warning', effect: 'level has no goal and cannot be completed' },
          empty: {
            severity: 'warning',
            expected: 'at least one { position, size }',
            effect: 'level has no goal and cannot be completed',
          },
        },
      ),
      checkpoints: boxArray(
        TriggerBoxSchema,
        'array of { position, size }',
        'checkpoints ignored',
        'Entering one makes its centre the respawn point.',
      ),
      hazards: boxArray(
        HazardSchema,
        'array of { position, size, patrol? }',
        'hazards ignored',
        'Touching an enabled one respawns the player.',
      ),
      payload: v.optional(PayloadSchema),
      terminals: boxArray(
        TerminalSchema,
        'array of { position, size, target }',
        'terminals ignored',
        'Volts uses one with the ability key to disable a hazard.',
      ),
      launchers: boxArray(
        LauncherSchema,
        'array of { position, size, velocity }',
        'launchers ignored',
        "Entering one sets the player's velocity.",
      ),
      partner: withHint(
        v.optional(
          vec2('Present: a second dog starts here. Bolts starts at `spawn`, Volts here, and C swaps between them.'),
        ),
        { severity: 'error', effect: 'partner ignored, one dog' },
      ),
      doors: boxArray(
        DoorSchema,
        'array of { id, position, size }',
        'doors ignored',
        'Solid boxes that plates and terminals open by id.',
      ),
      crates: boxArray(
        TriggerBoxSchema,
        'array of { position, size }',
        'crates ignored',
        'Heavy boxes: they fall, hold plates down, and break under a ground pound.',
      ),
      plates: boxArray(
        PlateSchema,
        'array of { position, size, target }',
        'plates ignored',
        'Pressure plates: pressed by a crate or Bolts.',
      ),
      cats: boxArray(CatSchema, 'array of { position, size, patrol? }', 'cats ignored', 'Space cats.'),
      collectibles: boxArray(
        TriggerBoxSchema,
        'array of { position, size }',
        'collectibles ignored',
        'Picked up on touch; counted in the mission results.',
      ),
      dialogue: boxArray(
        DialogueSchema,
        'array of { position, size, text }',
        'dialogue ignored',
        'Boxes that show a line the first time the driven dog enters them.',
      ),
      backgroundLayers: boxArray(
        BackgroundLayerSchema,
        'array of { image, ... }',
        'ignored, default background used',
        'Drawn back to front. Absent: the default background.',
        {
          severity: 'error',
          empty: {
            severity: 'warning',
            expected: 'at least one layer, or omit the field',
            effect: 'default background used',
          },
        },
      ),
      decor: boxArray(
        DecorSchema,
        'array of { image, position, ... }',
        'ignored, no decor drawn',
        'Images placed in the world.',
      ),
    }),
    v.description('A Bolts & Volts level. World units; +y is up; positions are box centres.'),
  ),
  { expected: 'a JSON object at the top level', severity: 'error', effect: 'built-in fallback platforms loaded' },
);

/** A level file as the format defines it (what the JSON Schema accepts). */
export type LevelFile = v.InferOutput<typeof LevelSchema>;

/** Keys a level may carry that are not part of the format: `$schema` points editors at the JSON Schema. */
export const META_KEYS = ['$schema'];

// --- what crosses into C++ ------------------------------------------------------------------------------------------

type Box = { position: Vec2; size: Vec2 };
/** A moving platform's path: back and forth between (x0, y0) and (x1, y1) at `speed` units/s. */
export type PlatformPatrol = v.InferOutput<typeof PlatformPatrolSchema>;
export type HazardPatrol = v.InferOutput<typeof HazardPatrolSchema>;
/**
 * A platform as C++ reads it. `oneWay` and `breakable` are only ever `true` when present; `patrol` only when all five
 * numbers are finite. C++ still keeps a zero-length or zero-speed patrol static.
 */
export type CorePlatform = Box & { oneWay?: true; breakable?: true; patrol?: PlatformPatrol };
/** Trigger box; entering it replaces the player's velocity with `velocity`. */
export type CoreLauncher = Box & Pick<v.InferOutput<typeof LauncherSchema>, 'velocity'>;
export type CoreHazard = Box & { id?: string; patrol?: HazardPatrol };
/** `target` is a door or hazard id (a legacy `disablesHazard` index arrives converted to one). */
export type CoreTerminal = Box & { target?: string };
export type CoreDoor = Box & { id: string };
export type CorePlate = Box & { target: string; latch?: true };
export type CatPatrol = v.InferOutput<typeof CatPatrolSchema>;
export type CoreCat = Box & { patrol?: CatPatrol; faceLeft?: true };

/**
 * The subset of a level that `Game::loadLevel` reads, already normalized: every entry is complete and every number
 * finite, so C++ reads it without checking types again. `decor`, `backgroundLayers`, `author` and the per-platform
 * `visual` flag are TS-only and never cross into C++.
 */
export type CoreLevel = Pick<LevelFile, 'name' | 'description' | 'spawn' | 'killY'> & {
  bounds?: { min: Vec2; max: Vec2 };
  camera?: NonNullable<LevelFile['camera']>;
  platforms: CorePlatform[];
  goals?: Box[];
  /** Triggers (same centre-and-size boxes as goals): entering one makes its centre the respawn point. */
  checkpoints?: Box[];
  hazards?: CoreHazard[];
  /** Present: the goals only complete while it is carried. */
  payload?: Box;
  terminals?: CoreTerminal[];
  launchers?: CoreLauncher[];
  /** Present: two dogs, Bolts at `spawn` and Volts here. */
  partner?: Vec2;
  doors?: CoreDoor[];
  crates?: Box[];
  plates?: CorePlate[];
  cats?: CoreCat[];
  collectibles?: Box[];
  /** The boxes only: the lines stay on the TypeScript side (`LevelData.dialogue`). */
  dialogue?: Box[];
};

// --- interpreting the schemas -----------------------------------------------------------------------------------------

type AnySchema = v.GenericSchema & {
  type: string;
  wrapped?: AnySchema;
  entries?: Record<string, AnySchema>;
  item?: AnySchema;
  pipe?: unknown[];
};

/** Strip `optional` and `pipe` wrappers: what the value itself must be, whether it may be absent, and the merged hint. */
export const unwrap = (schema: v.GenericSchema): { base: AnySchema; optional: boolean; hint: Hint } => {
  let current = schema as AnySchema;
  let optional = false;
  // Collected inner-first, so an outer (field-level) hint overrides the shared building block's.
  const hints: Hint[] = [];
  for (;;) {
    const own = getHint(current);
    if (own) hints.unshift(own);
    if (current.type === 'optional' && current.wrapped) {
      optional = true;
      current = current.wrapped;
    } else {
      break;
    }
  }
  return { base: current, optional, hint: Object.assign({}, ...hints) as Hint };
};

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Lenient parse, the normalizer's reading of a schema: an object fails when it is not an object or any required entry
 * fails; a failing optional entry is left out; an array keeps the items that parse. Returns `undefined` on failure.
 */
export const parseLenient = (schema: v.GenericSchema, value: unknown): unknown => {
  const { base } = unwrap(schema);
  if (base.type === 'object' && base.entries) {
    if (!isPlainObject(value)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(base.entries)) {
      const { optional } = unwrap(entry);
      const parsed = value[key] === undefined ? undefined : parseLenient(entry, value[key]);
      if (parsed === undefined) {
        if (!optional) return undefined;
        continue;
      }
      out[key] = parsed;
    }
    return out;
  }
  if (base.type === 'array' && base.item) {
    if (!Array.isArray(value)) return undefined;
    const item = base.item;
    return value.map((entry) => parseLenient(item, entry)).filter((entry) => entry !== undefined);
  }
  const result = v.safeParse(base, value);
  return result.success ? result.output : undefined;
};
