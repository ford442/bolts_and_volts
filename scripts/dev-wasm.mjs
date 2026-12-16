// `npm run dev:wasm`: the dev loop with C++ in it. Builds the debug WASM, starts vite, then watches cpp/src and cpp/*.response,
// rebuilds on change (debounced, one build at a time) and lets vite reload the page: em++ rewrites src/wasm/main.js, which
// the module graph depends on, so the dev server does a full reload by itself.
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';

const BUILD = ['run', '--silent', 'build:wasm:debug'];
const DEBOUNCE_MS = 250;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const build = () => new Promise((resolve) => {
  const started = Date.now();
  const child = spawn(npm, BUILD, { stdio: ['ignore', 'inherit', 'inherit'] });
  child.on('exit', (code) => {
    console.log(code === 0 ? `[dev:wasm] built in ${((Date.now() - started) / 1000).toFixed(1)}s` : `[dev:wasm] build FAILED (exit ${code}); fix the C++ and save again`);
    resolve(code === 0);
  });
});

console.log('[dev:wasm] initial debug build...');
if (!(await build())) {
  console.error('[dev:wasm] the first build failed; not starting vite.');
  process.exit(1);
}

const vite = spawn(npm, ['exec', 'vite', '--', ...process.argv.slice(2)], { stdio: 'inherit' });
vite.on('exit', (code) => process.exit(code ?? 0));

let timer = null;
let building = false;
let again = false;
const rebuild = async () => {
  if (building) { again = true; return; }
  building = true;
  do {
    again = false;
    await build();
  } while (again);
  building = false;
};
const onChange = (_event, file) => {
  if (file && !/\.(cpp|hpp|h|response)$/.test(file)) return;
  clearTimeout(timer);
  timer = setTimeout(() => { console.log(`[dev:wasm] ${file ?? 'change'} changed`); void rebuild(); }, DEBOUNCE_MS);
};
watch('cpp', { recursive: true }, onChange);
console.log('[dev:wasm] watching cpp/ (Ctrl+C to stop)');

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { vite.kill(); process.exit(0); });
