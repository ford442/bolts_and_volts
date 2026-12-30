/**
 * Writes build/level-corpus/<n>.json (the canonical text) and <n>.level (the blob) for every level of
 * tests/unit/levelCorpus.ts, for tests/native/level_differential.cpp: the old reader and the new one must agree on all of
 * them before the old one goes. Run both with scripts/test-level-differential.sh.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { canonicalLevelJson } from '../src/game/replay';
import { encodeLevel } from '../src/lib/levelEncoder';
import { levelCorpus } from '../tests/unit/levelCorpus';

const dir = 'build/level-corpus';
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const corpus = levelCorpus();
corpus.forEach(({ level }, i) => {
  writeFileSync(`${dir}/${i}.json`, canonicalLevelJson(level));
  writeFileSync(`${dir}/${i}.level`, encodeLevel(level));
});
writeFileSync(`${dir}/names.txt`, corpus.map(({ name }) => `${name.replaceAll('\n', ' ')}\n`).join(''));
console.log(`wrote ${corpus.length} levels to ${dir}`);
