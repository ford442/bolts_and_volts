import * as v from 'valibot';
import {
  BACKGROUND_MODE_ONLY_KEYS,
  LevelSchema,
  META_KEYS,
  backgroundLayerFor,
  isPlainObject,
  unwrap,
  type Hint,
  type Severity,
} from './levelSchema';

/**
 * Authoring-time level JSON validator.
 *
 * The loader (`normalizeLevelData`) is deliberately lenient: bad entries are skipped and missing values fall back to
 * defaults so a broken level still boots. That makes typos invisible. This module walks the same raw JSON against the
 * level schema (levelSchema.ts) and reports everything the loader would silently drop or default, with a field path,
 * what was expected and what was found. Structural issues (types, shapes, missing or unknown keys) come from the
 * schema and its hints; `RULES` below adds the checks that need more than one field.
 *
 * It is pure (no DOM, no console) so it can be unit tested; `reportLevelIssues` does the logging.
 * It never changes what gets loaded.
 */

export type LevelIssueSeverity = Severity;

export type LevelIssue = {
  severity: LevelIssueSeverity;
  /** Field path, e.g. `platforms[3].size.y`. Empty string means the document root. */
  path: string;
  expected: string;
  found: string;
  /** What the loader does about it, e.g. "entry skipped" or "using default 0.4". */
  effect: string;
};

type Vec = { x: number; y: number };

/** Human-readable description of a value for the "found" half of a message. */
export const describeValue = (value: unknown): string => {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'string') {
    return `string ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return `${typeof value} ${String(value)}`;
  if (Array.isArray(value)) return `array (length ${value.length})`;
  return 'object';
};

const editDistance = (a: string, b: string): number => {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
};

const suggestKey = (key: string, allowed: string[]): string | null => {
  let best: string | null = null;
  let bestDistance = 3;
  for (const candidate of allowed) {
    const distance = editDistance(key.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
};

const joinPath = (parent: string, key: string): string => (parent ? `${parent}.${key}` : key);

/** "expected ..." text for a schema without an `expected` hint. */
const defaultExpected = (base: { type: string; options?: readonly unknown[] }): string => {
  switch (base.type) {
    case 'number': return 'finite number';
    case 'boolean': return 'boolean';
    case 'string': return 'string';
    case 'picklist': return `one of: ${(base.options ?? []).join(', ')}`;
    default: return 'a valid value';
  }
};

/**
 * A node the walker has checked. `value` is the checked value when it matched its schema, `null` when it did not, and
 * `undefined` when it was absent; for an object, `fields` holds each entry's own result even when one failed.
 */
type Node = { path: string; raw: unknown; value: unknown; fields: Record<string, unknown>; parent: unknown };

type Walk = {
  add: (severity: Severity, path: string, expected: string, found: unknown, effect: string) => void;
  /** The checked value at a concrete path (see `Node.value`). */
  valueAt: (path: string) => unknown;
  root: Record<string, unknown>;
  // What later rules need from earlier ones.
  spawn: Vec | null;
  bounds: { min: Vec; max: Vec } | null;
  followY: boolean;
  /** For each hazard in the array: its index among the hazards the loader keeps, or null when it is dropped. */
  keptHazardIndex: (number | null)[];
};

type Rule = (node: Node, walk: Walk) => void;

const outsideBounds = (walk: Walk, point: Vec): boolean =>
  walk.bounds !== null && (point.x < walk.bounds.min.x || point.x > walk.bounds.max.x || point.y < walk.bounds.min.y || point.y > walk.bounds.max.y);

/** Warn about a box whose size is valid but not positive. */
const positiveSize = (effect: string, severity: () => Severity = () => 'warning'): Rule => (node, walk) => {
  const size = node.value as Vec | null | undefined;
  if (size && (size.x <= 0 || size.y <= 0)) walk.add(severity(), node.path, 'width and height > 0', `(${size.x}, ${size.y})`, effect);
};

const usableBounds = (walk: Walk) =>
  walk.bounds !== null && walk.bounds.max.x > walk.bounds.min.x && walk.bounds.max.y > walk.bounds.min.y;
const worldFallbackText = (walk: Walk) =>
  usableBounds(walk) ? 'ignored, derived from level bounds' : 'layer skipped (no usable level bounds to fall back on)';
const worldSeverity = (walk: Walk): Severity => (usableBounds(walk) ? 'warning' : 'error');

const checkImagePath = (walk: Walk, path: string, value: unknown, effect: string): void => {
  if (typeof value !== 'string' || value.trim() === '') {
    walk.add('error', path, 'non-empty image path string, e.g. "./background.webp"', value, effect);
    return;
  }
  const image = value.trim();
  if (image.includes('\\')) {
    walk.add('warning', path, 'forward-slash URL relative to public/', value, 'path contains a backslash and will probably fail to load');
  } else if (/^\/?public\//.test(image)) {
    walk.add('warning', path, 'URL relative to public/, e.g. "./file.png"', value, 'files in public/ are served from the site root, so a "public/" prefix will probably 404');
  }
};

/**
 * Checks that need more than the value's own schema, keyed by schema path (`[]` for any index). Each runs right after
 * the walker has checked that node (for an object: after all of its entries), so issues come out in field order.
 */
const RULES: Record<string, Rule> = {
  spawn: (node, walk) => { walk.spawn = (node.value as Vec | null) ?? null; },
  bounds: (node, walk) => {
    const min = node.fields.min as Vec | null | undefined;
    const max = node.fields.max as Vec | null | undefined;
    if (min && max) {
      walk.bounds = { min, max };
      if (min.x >= max.x) walk.add('error', 'bounds', 'min.x < max.x', `min.x ${min.x}, max.x ${max.x}`, 'camera clamp range is empty or inverted');
      if (min.y >= max.y) walk.add('error', 'bounds', 'min.y < max.y', `min.y ${min.y}, max.y ${max.y}`, 'camera clamp range is empty or inverted');
    }
    const spawn = walk.spawn;
    if (spawn && outsideBounds(walk, spawn)) {
      walk.add('warning', 'spawn', 'a point inside bounds', `(${spawn.x}, ${spawn.y}) outside bounds`, 'player starts outside the camera clamp area');
    }
  },
  killY: (node, walk) => {
    const killY = node.value as number | null | undefined;
    const spawn = walk.spawn;
    if (typeof killY === 'number' && spawn && spawn.y < killY) {
      walk.add('warning', 'killY', 'a height below spawn.y', `killY ${killY}, spawn.y ${spawn.y}`, 'the spawn is past the kill plane, so falling out never respawns the player');
    }
  },
  'camera.followY': (node, walk) => { walk.followY = node.value === true; },
  'camera.verticalDeadzone': (node, walk) => {
    const deadzone = node.value as number | null | undefined;
    if (typeof deadzone === 'number' && deadzone < 0) walk.add('warning', node.path, 'number >= 0', `number ${deadzone}`, 'clamped to 0');
  },
  camera: (node, walk) => {
    if (!isPlainObject(node.raw)) return;
    const camera = node.raw;
    if (!walk.followY && (camera.verticalDeadzone !== undefined || camera.lookAheadY !== undefined)) {
      walk.add('warning', 'camera', 'camera.followY: true for verticalDeadzone / lookAheadY to matter', `followY ${describeValue(camera.followY)}`, 'vertical settings have no effect');
    }
  },

  'platforms[].size': positiveSize('platform has no collidable area'),
  'platforms[].patrol': (node, walk) => {
    const patrol = node.value as { x0: number; y0: number; x1: number; y1: number; speed: number } | null | undefined;
    if (!patrol) return;
    const { x0, y0, x1, y1, speed } = patrol;
    if (speed < 0) walk.add('warning', `${node.path}.speed`, 'number >= 0', `number ${speed}`, 'using its absolute value');
    if (speed === 0) walk.add('warning', `${node.path}.speed`, 'number > 0 for a patrol', 'number 0', 'platform is static');
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lengthSq = dx * dx + dy * dy;
    const platformPath = node.path.slice(0, -'.patrol'.length);
    const position = walk.valueAt(`${platformPath}.position`) as Vec | null | undefined;
    if (lengthSq === 0) {
      walk.add('warning', node.path, '(x0, y0) and (x1, y1) apart', `both (${x0}, ${y0})`, 'path has no length, platform is static');
    } else if (speed !== 0 && position) {
      // The simulation starts a mover at the point of its path nearest the authored centre.
      const t = Math.min(1, Math.max(0, ((position.x - x0) * dx + (position.y - y0) * dy) / lengthSq));
      const nearest = { x: x0 + dx * t, y: y0 + dy * t };
      if (Math.hypot(position.x - nearest.x, position.y - nearest.y) > 1e-3) {
        walk.add('warning', `${platformPath}.position`, 'a point on the patrol path', `(${position.x}, ${position.y})`, `starts at the nearest point of its path, (${nearest.x}, ${nearest.y})`);
      }
    }
  },

  'goals[].size': positiveSize('goal has no area to touch'),
  'goals[]': (node, walk) => {
    const position = node.fields.position as Vec | null | undefined;
    if (position && outsideBounds(walk, position)) {
      walk.add('warning', `${node.path}.position`, 'a point inside bounds', `(${position.x}, ${position.y}) outside bounds`, 'goal may be unreachable by the camera');
    }
  },
  'checkpoints[].size': positiveSize('checkpoint has no area to touch'),

  'hazards[].size': positiveSize('hazard has no area to touch'),
  'hazards[].patrol': (node, walk) => {
    const patrol = node.value as { x0: number; x1: number; speed: number } | null | undefined;
    if (!patrol) return;
    const { x0, x1, speed } = patrol;
    if (x0 > x1) walk.add('warning', node.path, 'x0 <= x1', `x0 ${x0}, x1 ${x1}`, 'endpoints swapped');
    if (speed < 0) walk.add('warning', `${node.path}.speed`, 'number >= 0', `number ${speed}`, 'using its absolute value');
    if (speed === 0) walk.add('warning', `${node.path}.speed`, 'number > 0 for a patrol', 'number 0', 'hazard is static');
    const hazardPath = node.path.slice(0, -'.patrol'.length);
    const position = walk.valueAt(`${hazardPath}.position`) as Vec | null | undefined;
    if (speed !== 0 && position && (position.x < Math.min(x0, x1) || position.x > Math.max(x0, x1))) {
      walk.add('warning', `${hazardPath}.position.x`, `a value in [${Math.min(x0, x1)}, ${Math.max(x0, x1)}]`, `number ${position.x}`, 'clamped into the patrol range');
    }
  },
  'hazards[]': (node, walk) => {
    const kept = walk.keptHazardIndex.filter((index) => index !== null).length;
    walk.keptHazardIndex.push(node.fields.position && node.fields.size ? kept : null);
  },

  'payload.size': positiveSize('payload can never be picked up, so the level cannot be completed'),
  payload: (node, walk) => {
    const goals = walk.root.goals;
    if (node.fields.position && node.fields.size && !(Array.isArray(goals) && goals.length > 0)) {
      walk.add('warning', 'payload', 'at least one goal to deliver it to', 'a payload with no goals', 'the payload has nowhere to go');
    }
  },

  'terminals[].size': positiveSize('terminal can never be reached'),
  'terminals[].disablesHazard': (node, walk) => {
    const target = node.value as number | null | undefined;
    if (typeof target !== 'number') return;
    const terminal = node.parent as Record<string, unknown>;
    if (terminal.target !== undefined) {
      walk.add('warning', node.path, 'either target or disablesHazard', 'both', 'disablesHazard ignored, target wins');
      return;
    }
    walk.add('warning', node.path, '"target": a hazard id (give the hazard an "id")', `number ${target}`, 'deprecated, still loaded as that hazard');
    const keptHazards = walk.keptHazardIndex.filter((index) => index !== null).length;
    if (target >= keptHazards) {
      walk.add('warning', node.path, `an index below ${keptHazards} (the number of valid hazards)`, `number ${target}`, 'terminal disables nothing');
    } else if (walk.keptHazardIndex.indexOf(target) !== target) {
      // Some hazards before it were dropped, so the index no longer means the array position the author sees.
      walk.add('warning', node.path, 'an index that ignores no dropped hazards', `number ${target}`, `targets hazards[${walk.keptHazardIndex.indexOf(target)}] because invalid hazards before it are skipped`);
    }
  },

  'terminals[]': (node, walk) => {
    if (node.value && node.raw && isPlainObject(node.raw) && node.raw.target === undefined && node.raw.disablesHazard === undefined) {
      walk.add('warning', `${node.path}.target`, 'id of a door or hazard', undefined, 'terminal does nothing');
    }
  },

  'launchers[].size': positiveSize('launcher has no area to touch'),
  'doors[].size': positiveSize('door blocks nothing'),
  'crates[].size': positiveSize('crate has no body'),
  'plates[].size': positiveSize('plate can never be pressed'),
  'cats[].size': positiveSize('cat has no body'),
  'cats[].patrol': (node, walk) => {
    const patrol = node.value as { x0: number; x1: number; speed: number } | null | undefined;
    if (!patrol) return;
    const { x0, x1, speed } = patrol;
    if (x0 > x1) walk.add('warning', node.path, 'x0 <= x1', `x0 ${x0}, x1 ${x1}`, 'endpoints swapped');
    if (speed < 0) walk.add('warning', `${node.path}.speed`, 'number >= 0', `number ${speed}`, 'using its absolute value');
    const catPath = node.path.slice(0, -'.patrol'.length);
    const position = walk.valueAt(`${catPath}.position`) as Vec | null | undefined;
    if (position && (position.x < Math.min(x0, x1) || position.x > Math.max(x0, x1))) {
      walk.add('warning', `${catPath}.position.x`, `a value in [${Math.min(x0, x1)}, ${Math.max(x0, x1)}]`, `number ${position.x}`, 'clamped into the patrol range');
    }
  },
  'collectibles[].size': positiveSize('collectible can never be picked up'),
  'dialogue[].size': positiveSize('line is never shown'),
  partner: (node, walk) => {
    const partner = node.value as Vec | null | undefined;
    if (partner && outsideBounds(walk, partner)) {
      walk.add('warning', node.path, 'a point inside bounds', `(${partner.x}, ${partner.y}) outside bounds`, 'the second dog may start off camera');
    }
  },

  'backgroundLayers[].image': (node, walk) => {
    if (node.value) checkImagePath(walk, node.path, node.raw, 'entry skipped');
  },
  'backgroundLayers[].mode': (node, walk) => {
    if (!isPlainObject(node.parent)) return;
    const layer = node.parent;
    const layerPath = node.path.slice(0, -'.mode'.length);
    const world = layer.mode === 'world';
    for (const key of world ? BACKGROUND_MODE_ONLY_KEYS.parallax : BACKGROUND_MODE_ONLY_KEYS.world) {
      if (layer[key] === undefined) continue;
      if (world) walk.add('warning', `${layerPath}.${key}`, 'only used by mode "parallax"', `${key} set on a world layer`, 'ignored');
      else walk.add('warning', `${layerPath}.${key}`, 'only used by mode "world" (set "mode": "world")', `${key} set on a parallax layer`, 'ignored');
    }
  },
  'backgroundLayers[].size': positiveSize('', () => 'warning'),
  'backgroundLayers[]': (node, walk) => {
    if (!isPlainObject(node.raw) || node.raw.mode === 'world') return;
    const scale = node.fields.scale as number | null | undefined;
    const scrollY = node.fields.scrollFactorY as number | null | undefined;
    if (typeof scale === 'number' && scale <= 0) walk.add('warning', `${node.path}.scale`, 'number > 0', `number ${scale}`, 'clamped to 0.01');
    if (typeof scrollY === 'number' && scrollY !== 0 && !walk.followY) {
      walk.add('warning', `${node.path}.scrollFactorY`, 'camera.followY: true for vertical parallax to be visible', `number ${scrollY} with followY off`, 'no visible effect');
    }
  },

  'decor[].texture': (node, walk) => {
    if (!isPlainObject(node.parent)) return;
    const item = node.parent;
    const itemPath = node.path.slice(0, -'.texture'.length);
    // Loader: `image` wins if it is a string, otherwise `texture` is used.
    const imageKey = typeof item.image === 'string' ? 'image' : (typeof item.texture === 'string' ? 'texture' : 'image');
    if (item.image === undefined && item.texture === undefined) {
      walk.add('error', `${itemPath}.image`, 'non-empty image path string (or "texture")', undefined, 'entry skipped');
    } else {
      checkImagePath(walk, `${itemPath}.${imageKey}`, item[imageKey], 'entry skipped');
    }
  },
  'decor[]': (node, walk) => {
    if (!isPlainObject(node.raw) || node.raw.uv === undefined) return;
    const uv = node.raw.uv;
    const uvValid = Array.isArray(uv) && uv.length === 4 && uv.every((n) => typeof n === 'number' && Number.isFinite(n)) && (uv[2] as number) > 0 && (uv[3] as number) > 0;
    if (!uvValid) {
      walk.add('warning', `${node.path}.uv`, '[x, y, w, h] — 4 finite numbers with w > 0 and h > 0', Array.isArray(uv) ? `array ${JSON.stringify(uv)}` : uv, 'ignored, whole image used');
    }
  },
};

/**
 * Ids and targets, once every entry has been checked: doors and hazards share one namespace (the first entry with an
 * id wins, as in the simulation), every plate and terminal target must name one, and a door nothing opens stays shut.
 */
RULES[''] = (_node, walk) => {
  const owners = new Map<string, string>();
  const claim = (list: string) => {
    const items = walk.root[list];
    if (!Array.isArray(items)) return;
    items.forEach((_, index) => {
      const path = `${list}[${index}]`;
      const id = walk.valueAt(`${path}.id`);
      if (!walk.valueAt(path) || typeof id !== 'string') return;
      const first = owners.get(id);
      if (first) walk.add('warning', `${path}.id`, 'an id no earlier door or hazard uses', id, `already used by ${first}: targets reach that one only`);
      else owners.set(id, path);
    });
  };
  claim('doors');
  claim('hazards');

  const targeted = new Set<string>();
  const checkTargets = (list: string, what: string) => {
    const items = walk.root[list];
    if (!Array.isArray(items)) return;
    items.forEach((_, index) => {
      const path = `${list}[${index}]`;
      const target = walk.valueAt(`${path}.target`);
      if (!walk.valueAt(path) || typeof target !== 'string') return;
      targeted.add(target);
      if (!owners.has(target)) {
        const known = [...owners.keys()];
        walk.add('warning', `${path}.target`, known.length > 0 ? `one of: ${known.join(', ')}` : 'the id of a door or hazard', target, `${what} does nothing`);
      }
    });
  };
  checkTargets('plates', 'plate');
  checkTargets('terminals', 'terminal');

  const doors = walk.root.doors;
  if (Array.isArray(doors)) {
    doors.forEach((_, index) => {
      const path = `doors[${index}]`;
      const id = walk.valueAt(`${path}.id`);
      if (walk.valueAt(path) && typeof id === 'string' && owners.get(id) === path && !targeted.has(id)) {
        walk.add('warning', `${path}.id`, 'the target of a plate or terminal', id, 'no plate or terminal names it: the door never opens');
      }
    });
  }
};

/** World layers: whether position and size may be absent, and how bad a bad one is, depend on the level's bounds. */
const HINT_OVERRIDES: Record<string, (walk: Walk) => Hint> = {
  'backgroundLayers[].position': (walk) => ({
    severity: worldSeverity(walk),
    effect: worldFallbackText(walk),
    ...(usableBounds(walk) ? {} : { missing: { severity: 'error', expected: '{ "x": number, "y": number } (or valid level bounds to centre on)', effect: worldFallbackText(walk) } }),
  }),
  'backgroundLayers[].size': (walk) => ({
    severity: worldSeverity(walk),
    effect: worldFallbackText(walk),
    ...(usableBounds(walk) ? {} : { missing: { severity: 'error', expected: '{ "x": number, "y": number } (or valid level bounds to fit)', effect: worldFallbackText(walk) } }),
  }),
};
// The world-layer size rule reports with the same severity and text as a bad size.
RULES['backgroundLayers[].size'] = (node, walk) => positiveSize(worldFallbackText(walk), () => worldSeverity(walk))(node, walk);

/** Which schema an object is checked against, when it depends on the value (a background layer's `mode`). */
const SELECT: Record<string, (raw: Record<string, unknown>) => v.GenericSchema> = {
  'backgroundLayers[]': backgroundLayerFor,
};

export const validateLevel = (level: unknown): LevelIssue[] => {
  const issues: LevelIssue[] = [];
  const values = new Map<string, unknown>();
  const walk: Walk = {
    add: (severity, path, expected, found, effect) => {
      issues.push({ severity, path, expected, found: describeValue(found), effect });
    },
    valueAt: (path) => values.get(path),
    root: isPlainObject(level) ? level : {},
    spawn: null,
    bounds: null,
    followY: false,
    keptHazardIndex: [],
  };

  const checkUnknownKeys = (path: string, obj: Record<string, unknown>, allowed: string[], meta: string[]): void => {
    for (const key of Object.keys(obj)) {
      if (allowed.includes(key) || meta.includes(key)) continue;
      const suggestion = suggestKey(key, allowed);
      walk.add('warning', joinPath(path, key), `one of: ${allowed.join(', ')}`, `unknown key "${key}"`, suggestion ? `ignored — did you mean "${suggestion}"?` : 'ignored');
    }
  };

  /**
   * Check `raw` against `schema` and report what does not match, with `inherited` severity and effect unless the
   * schema's own hint says otherwise. Children are checked in schema order, then the rule for `pattern` runs.
   */
  const check = (path: string, pattern: string, raw: unknown, schema: v.GenericSchema, inherited: { severity: Severity; effect: string }, parent: unknown): unknown => {
    const unwrapped = unwrap(schema);
    const { base, optional } = unwrapped;
    const hint: Hint = { ...unwrapped.hint, ...HINT_OVERRIDES[pattern]?.(walk) };
    const severity = hint.severity ?? inherited.severity;
    const effect = hint.effect ?? inherited.effect;
    const expected = hint.expected ?? defaultExpected(base as { type: string });
    const fields: Record<string, unknown> = {};
    let value: unknown;

    if (hint.check === false) {
      value = raw;
    } else if (raw === undefined) {
      if (!optional) walk.add(severity, path, expected, undefined, effect);
      else if (hint.missing) walk.add(hint.missing.severity, path, hint.missing.expected ?? expected, undefined, hint.missing.effect);
      value = optional ? undefined : null;
    } else if (base.type === 'object' && base.entries) {
      if (!isPlainObject(raw)) {
        walk.add(severity, path, expected, raw, effect);
        value = null;
      } else {
        const selected = SELECT[pattern]?.(raw) ?? schema;
        const entries = unwrap(selected).base.entries ?? {};
        if (hint.unknownKeys !== false) checkUnknownKeys(path, raw, Object.keys(base.entries), pattern === '' ? META_KEYS : []);
        const childInherited = { severity, effect: hint.entriesEffect ?? effect };
        let ok = true;
        for (const [key, entry] of Object.entries(entries)) {
          const child = check(joinPath(path, key), joinPath(pattern, key), raw[key], entry, childInherited, raw);
          fields[key] = child;
          if (child === null) ok = false;
        }
        value = ok ? fields : null;
      }
    } else if (base.type === 'array' && base.item) {
      if (!Array.isArray(raw)) {
        walk.add(severity, path, expected, raw, effect);
        value = null;
      } else {
        if (raw.length === 0 && hint.empty) walk.add(hint.empty.severity, path, hint.empty.expected ?? expected, raw, hint.empty.effect);
        const item = base.item;
        value = raw.map((entry, index) => check(`${path}[${index}]`, `${pattern}[]`, entry, item, { severity, effect }, raw));
      }
    } else if (v.is(base, raw)) {
      value = raw;
    } else {
      walk.add(severity, path, expected, raw, effect);
      value = null;
    }

    values.set(path, value);
    RULES[pattern]?.({ path, raw, value, fields, parent }, walk);
    return value;
  };

  check('', '', level, LevelSchema, { severity: 'error', effect: 'entry skipped' }, undefined);
  return issues;
};

/** One-line, grep-friendly rendering of an issue. */
export const formatLevelIssue = (levelLabel: string, issue: LevelIssue): string => {
  const location = issue.path || '(root)';
  return `[level ${levelLabel}] ${location}: expected ${issue.expected}, found ${issue.found} — ${issue.effect}`;
};

export type LevelIssueSummary = { errors: number; warnings: number; first: string | null };

export const summarizeLevelIssues = (levelLabel: string, issues: LevelIssue[]): LevelIssueSummary => {
  const errors = issues.filter((issue) => issue.severity === 'error');
  const warnings = issues.length - errors.length;
  const first = errors[0] ?? issues[0];
  return { errors: errors.length, warnings, first: first ? formatLevelIssue(levelLabel, first) : null };
};

/** Logs each issue (errors via console.error, warnings via console.warn). Silent when there are none. */
export const reportLevelIssues = (
  levelLabel: string,
  issues: LevelIssue[],
  sink: Pick<Console, 'warn' | 'error'> = console,
): void => {
  for (const issue of issues) {
    const message = formatLevelIssue(levelLabel, issue);
    if (issue.severity === 'error') sink.error(message);
    else sink.warn(message);
  }
};
