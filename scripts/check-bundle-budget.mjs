// Size budget for the production JS and WASM (dist/assets), next to `check:assets` (which budgets public/).
// Run after `npm run build`: `npm run check:bundle`. Limits sit about 10% over today's sizes (main chunk 319 kB / 104 kB gzip,
// lazy editor 48 kB, wasm 96 kB / 37 kB gzip): a PR that blows one should say why and raise the number here. The wasm went
// from 84 to 96 kB with saved states (capture, restore and hash of the simulation state, cpp/src/sim/SimState.cpp). The
// main chunk is 356 kB: Vite 8 put it at 351, and interpolation, the atlas and streamed music added 5.
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const KB = 1024;
const budgets = [
  // [name, filename pattern, max bytes, max gzip bytes]
  ['main chunk (React, game shell, renderer)', /^index-.*\.js$/, 366 * KB, 118 * KB],
  ['game runtime chunk', /^main-.*\.js$/, 30 * KB, 12 * KB],
  ['level editor (lazy)', /^LevelEditor-.*\.js$/, 56 * KB, 20 * KB],
  ['level share decoder (lazy)', /^levelShare-.*\.js$/, 6 * KB, 3 * KB],
  ['wasm', /\.wasm$/, 106 * KB, 41 * KB],
];
const TOTAL_JS = 480 * KB;

const dir = 'dist/assets';
let files;
try {
  files = readdirSync(dir);
} catch {
  console.error(`${dir} not found: run npm run build first.`);
  process.exit(1);
}

const failures = [];
const kb = (n) => `${(n / KB).toFixed(1)} kB`;
for (const [name, pattern, max, maxGzip] of budgets) {
  const matches = files.filter((file) => pattern.test(file));
  if (matches.length === 0) { failures.push(`${name}: no file matches ${pattern}`); continue; }
  for (const file of matches) {
    const bytes = readFileSync(`${dir}/${file}`);
    const gzip = gzipSync(bytes).length;
    const ok = bytes.length <= max && gzip <= maxGzip;
    console.log(`${ok ? 'ok  ' : 'OVER'} ${name}: ${file} ${kb(bytes.length)} (limit ${kb(max)}), gzip ${kb(gzip)} (limit ${kb(maxGzip)})`);
    if (!ok) failures.push(`${name}: ${file} is ${kb(bytes.length)} / ${kb(gzip)} gzip`);
  }
}
const total = files.filter((file) => file.endsWith('.js')).reduce((sum, file) => sum + readFileSync(`${dir}/${file}`).length, 0);
console.log(`${total <= TOTAL_JS ? 'ok  ' : 'OVER'} all JS: ${kb(total)} (limit ${kb(TOTAL_JS)})`);
if (total > TOTAL_JS) failures.push(`all JS is ${kb(total)}`);

if (failures.length > 0) {
  console.error(`\nBundle budget exceeded:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
