// The C++ source list lives in two places: cpp/emscripten-common.response (the WASM build) and cpp/sim-sources.txt (the
// native tests). This fails when they drift apart, or when a .cpp under cpp/src is in neither. `npm run check:sources`.
import { readdirSync, readFileSync } from 'node:fs';

const lines = (file) => readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = `${dir}/${entry.name}`;
  return entry.isDirectory() ? walk(path) : [path];
});

const wasm = lines('cpp/emscripten-common.response').filter((line) => line.endsWith('.cpp'));
const sim = lines('cpp/sim-sources.txt');
const onDisk = walk('cpp/src').filter((path) => path.endsWith('.cpp'));
const wasmOnly = new Set(['cpp/src/main.cpp', 'cpp/src/Game.cpp']);

const problems = [];
const diff = (what, a, b) => {
  for (const item of a) if (!b.includes(item)) problems.push(`${what}: ${item}`);
};
diff('in cpp/sim-sources.txt but not in the response file', sim, wasm);
diff('in the response file but not in cpp/sim-sources.txt (and not main.cpp / Game.cpp)', wasm.filter((file) => !wasmOnly.has(file)), sim);
diff('on disk but in neither list', onDisk, wasm);
diff('listed but missing on disk', [...wasm, ...sim], onDisk);

if (problems.length > 0) {
  console.error(`C++ source lists disagree:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`C++ source lists agree (${sim.length} sim sources, ${wasm.length} in the WASM build).`);
