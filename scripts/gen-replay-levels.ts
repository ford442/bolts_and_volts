/**
 * Writes tests/replays/levels/<id>.json for every level in public/levels/manifest.json: exactly the canonical text of
 * the level as the simulation reads it (`canonicalLevelJson(normalizeLevelData(json).coreLevel)`, no trailing newline).
 * The native replay test parses these files (it has no level normalizer) and hashes their bytes, so the hash in a
 * replay header is the hash of the file. tests/unit/goldenReplays.test.ts fails when a file is stale.
 *
 *   npm run gen:replay-levels
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canonicalLevelJson } from '../src/game/replay';
import { normalizeLevelData } from '../src/lib/levelData';
import { normalizeLevelManifest } from '../src/lib/levelManifest';

const root = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));

const REPLAY_LEVELS_DIR = root('tests/replays/levels');

const manifest = normalizeLevelManifest(JSON.parse(readFileSync(root('public/levels/manifest.json'), 'utf8')));
mkdirSync(REPLAY_LEVELS_DIR, { recursive: true });
for (const entry of manifest) {
  const level: unknown = JSON.parse(readFileSync(root(`public/levels/${entry.file}`), 'utf8'));
  const file = `${REPLAY_LEVELS_DIR}/${entry.id}.json`;
  writeFileSync(file, canonicalLevelJson(normalizeLevelData(level).coreLevel));
  console.log(`wrote ${file}`);
}
