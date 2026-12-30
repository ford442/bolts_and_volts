/**
 * Writes tests/replays/levels/<id>.level for every level in public/levels/manifest.json: the level blob the game would
 * hand the simulation (docs/architecture/level-blob.md), for the native tests and `npm run record:replays`, which have no
 * level normalizer. The hash in a replay header is the hash of these bytes. tests/unit/goldenReplays.test.ts fails when a
 * file is stale.
 *
 *   npm run gen:replay-levels
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeLevelData } from '../src/lib/levelData';
import { encodeLevel } from '../src/lib/levelEncoder';
import { normalizeLevelManifest } from '../src/lib/levelManifest';

const root = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));

const REPLAY_LEVELS_DIR = root('tests/replays/levels');

const manifest = normalizeLevelManifest(JSON.parse(readFileSync(root('public/levels/manifest.json'), 'utf8')));
mkdirSync(REPLAY_LEVELS_DIR, { recursive: true });
// A level that left the manifest leaves its file: the native tests play every file in the directory.
for (const name of readdirSync(REPLAY_LEVELS_DIR)) {
  if (name.endsWith('.level') && !manifest.some((entry) => `${entry.id}.level` === name)) rmSync(`${REPLAY_LEVELS_DIR}/${name}`);
}
for (const entry of manifest) {
  const level: unknown = JSON.parse(readFileSync(root(`public/levels/${entry.file}`), 'utf8'));
  const file = `${REPLAY_LEVELS_DIR}/${entry.id}.level`;
  writeFileSync(file, encodeLevel(normalizeLevelData(level).coreLevel));
  console.log(`wrote ${file}`);
}
