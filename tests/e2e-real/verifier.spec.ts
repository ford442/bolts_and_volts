import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decodeReplay } from '../../src/game/replay';
import { readGoldens } from './realWasm';

// The verifier build (`npm run build:wasm:verifier`) in a Web Worker: the glue's other browser environment, loaded with no
// options. Its files are served from build/verifier by the test, because they are never part of dist/.

const at = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const read = (path: string): Buffer => readFileSync(at(path));

const WORKER = `
  import createWasmModule from './simulation.mjs';
  onmessage = async ({ data: { level, runs } }) => {
    const module = await createWasmModule();
    const game = new module.Game();
    let results = null;
    game.setLevelCompleteCallback((counts) => { results = { ...counts }; });
    const address = game.levelBuffer(level.length);
    module.HEAPU8.set(level, address);
    const loaded = game.loadLevel(address, level.length);
    for (const { bits, length } of runs) {
      for (let i = 0; i < length; i++) {
        game.handleInput({ left: !!(bits & 1), right: !!(bits & 2), jump: !!(bits & 4), abilityKey: !!(bits & 8), swap: !!(bits & 16) });
        game.update(1 / 60);
      }
    }
    postMessage({ loaded, results, stateHash: game.stateHash() });
  };
`;

test('the verifier build loads in a Web Worker and plays a golden replay', async ({ page }) => {
  test.skip(!process.env.CI && !existsSync(at('build/verifier/simulation.mjs')), 'needs npm run build:wasm:verifier');
  await page.route('**/verifier/*', (route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop();
    if (file === 'worker.mjs') return route.fulfill({ contentType: 'text/javascript', body: WORKER });
    if (file === 'simulation.mjs') return route.fulfill({ contentType: 'text/javascript', body: read('build/verifier/simulation.mjs') });
    if (file === 'simulation.wasm') return route.fulfill({ contentType: 'application/wasm', body: read('build/verifier/simulation.wasm') });
    return route.abort();
  });
  await page.goto('/');

  const golden = readGoldens().find(({ id }) => id === 'courier-3')!;
  const decoded = decodeReplay(golden.code);
  if (!decoded.ok) throw new Error(decoded.error);
  const outcome = await page.evaluate(({ level, runs }) => new Promise((resolve, reject) => {
    const worker = new Worker('/verifier/worker.mjs', { type: 'module' });
    worker.onmessage = (event) => { resolve(event.data); worker.terminate(); };
    worker.onerror = (event) => reject(new Error(event.message || 'the worker failed to load'));
    worker.postMessage({ level: Uint8Array.from(level), runs });
  }), { level: [...read(`tests/replays/levels/${golden.id}.level`)], runs: decoded.replay.runs });

  const lastHash = read(`tests/replays/${golden.id}.trace`).toString('utf8').trim().split('\n').at(-1)!.split(' ')[1];
  expect(outcome).toEqual({ loaded: true, results: golden.counts, stateHash: lastHash });
});
