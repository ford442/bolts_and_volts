import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeLevelData, type CoreLevel } from '../../src/lib/levelData';
import { normalizeLevelManifest } from '../../src/lib/levelManifest';

/**
 * Levels for checking that TypeScript and C++ mean the same thing by a level: every shipped one, one that uses every
 * field of the format, and mutations of all of them (a value removed, or replaced by one of another type or an extreme
 * number), each put through the normalizer, as everything that reaches the simulation is. Deterministic.
 */

const root = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const readJson = (path: string): unknown => JSON.parse(readFileSync(root(path), 'utf8'));

const box = (x: number, y: number, w = 1, h = 1) => ({ position: { x, y }, size: { x: w, y: h } });

/** Every field C++ reads, in every form the normalizer lets through. */
export const FULL_LEVEL = {
  name: 'Everything',
  description: 'Uses every field.',
  spawn: { x: -3.1, y: 0.7 },
  partner: { x: -2.3, y: 0.9 },
  bounds: { min: { x: -11.5, y: -4.25 }, max: { x: 31.7, y: 9.6 } },
  killY: -13.37,
  camera: { followY: true, verticalDeadzone: 0.6, lookAheadY: 1.1 },
  payload: box(1.3, 0.4, 0.45, 0.35),
  platforms: [
    box(0, -1, 40, 0.5),
    { ...box(2.2, 1.4, 1.7, 0.2), oneWay: true },
    { ...box(4.4, 1.9, 1.1, 0.3), breakable: true },
    { ...box(6.6, 2.1, 1.3, 0.25), oneWay: true, breakable: true, patrol: { x0: 5.5, y0: 2.1, x1: 8.8, y1: 3.3, speed: 1.6 } },
  ],
  goals: [box(20.2, 0.3), box(21.4, 0.6, 1.5, 2)],
  checkpoints: [box(3.3, 0.1, 0.5, 1.2)],
  hazards: [
    { ...box(7.7, -0.6, 0.8, 0.4), id: 'laser' },
    { ...box(9.9, -0.5, 0.7, 0.3), id: 'drone-Ü', patrol: { x0: 9.1, x1: 11.3, speed: 1.2 } },
    box(12.1, -0.4, 0.6, 0.2),
    { ...box(12.9, -0.4, 0.6, 0.2), patrol: { x0: 14, x1: 12.5, speed: -0.5 } },
  ],
  terminals: [
    { ...box(5.1, 0.2), target: 'gate' },
    { ...box(5.8, 0.2), target: 'laser' },
    box(6.1, 0.2),
    { ...box(6.4, 0.2), disablesHazard: 2 },
  ],
  launchers: [{ ...box(8.3, -0.7, 0.9, 0.1), velocity: { x: 2.5, y: 11.5 } }],
  doors: [{ ...box(13.3, 0.5, 0.3, 2), id: 'gate' }, { ...box(15.5, 0.5, 0.3, 2), id: '扉' }],
  crates: [box(14.1, 3.2, 0.8, 0.8)],
  plates: [{ ...box(14.2, -0.7, 0.9, 0.1), target: '扉' }, { ...box(16.2, -0.7, 0.9, 0.1), target: 'gate', latch: true }],
  cats: [
    { ...box(17.7, -0.4, 0.9, 0.6), patrol: { x0: 16.6, x1: 18.8, speed: 0.9 }, faceLeft: true },
    box(19.1, -0.4, 0.9, 0.6),
  ],
  collectibles: [box(1.1, 2.2, 0.3, 0.3), box(2.6, 2.7, 0.3, 0.3)],
  dialogue: [{ ...box(-1.9, 0.8, 0.6, 1.4), text: 'Hello.', speaker: 'Bolts' }],
};

type Path = (string | number)[];
const pathsOf = (value: unknown, path: Path = []): Path[] => {
  if (typeof value !== 'object' || value === null) return [path];
  return [...(path.length > 0 ? [path] : []), ...Object.entries(value).flatMap(([key, entry]) => pathsOf(entry, [...path, Array.isArray(value) ? Number(key) : key]))];
};

const REMOVE = Symbol('remove');
// -0 and 0 are different bits; 1e-46 rounds to 0, 1e-42 is a denormal, 16777217 is no float32, 1e39 is past float range.
const REPLACEMENTS: unknown[] = [
  REMOVE, null, 'laser', '', true, false, [], {}, 0, -0, -1, 0.1, 1e-46, -1e-42, 16777217, 3.4028235e38, 1e39, -1e39,
];

const mutate = (level: unknown, path: Path, replacement: unknown): unknown => {
  const copy = structuredClone(level) as Record<string | number, unknown>;
  let at = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  const last = path[path.length - 1];
  if (replacement !== REMOVE) at[last] = replacement;
  else if (Array.isArray(at)) at.splice(last as number, 1);
  else delete at[last];
  return copy;
};

export type CorpusLevel = { name: string; level: CoreLevel };

export const shippedLevels = (): CorpusLevel[] =>
  normalizeLevelManifest(readJson('public/levels/manifest.json')).map(({ id, file }) => ({ name: id, level: normalizeLevelData(readJson(`public/levels/${file}`)).coreLevel }));

/** About 5000 levels: every mutation of `FULL_LEVEL`, and a sample of those of each shipped level. */
export const levelCorpus = (): CorpusLevel[] => {
  const out = [...shippedLevels(), { name: 'full', level: normalizeLevelData(FULL_LEVEL).coreLevel }, { name: 'empty', level: normalizeLevelData({}).coreLevel }];
  const add = (id: string, level: unknown, every: number) => {
    let n = 0;
    for (const path of pathsOf(level)) {
      for (const replacement of REPLACEMENTS) {
        if (n++ % every !== 0) continue;
        out.push({ name: `${id}: ${path.join('.')} = ${String(replacement)}`, level: normalizeLevelData(mutate(level, path, replacement)).coreLevel });
      }
    }
  };
  add('full', FULL_LEVEL, 1);
  for (const { id, file } of normalizeLevelManifest(readJson('public/levels/manifest.json'))) add(id, readJson(`public/levels/${file}`), 37);
  return out;
};
