import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INPUT_BIT, bitsToInput, decodeReplay, type ReplayRun } from '../../src/game/replay';
import type { GameModule } from '../../src/wasm/loader';
import { VERIFIER_JS, VERIFIER_WASM, wasmBuilt } from './wasmHarness';

/**
 * The verifier build used the way a server would use it (cpp/README.md, "The verifier build"): import the glue, call the
 * factory with nothing, hand it a level's bytes and a replay's keys, read what the simulation counted.
 */

const at = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const GAME_WASM = at('src/wasm/main.wasm');
// `npm run dev` leaves a debug build there: another binary, with a source map section.
const releaseGameBuilt = existsSync(GAME_WASM) && !readFileSync(GAME_WASM).includes('sourceMappingURL');

describe.skipIf(!wasmBuilt)('the verifier build', () => {
  it('loads in Node as it is and plays a golden replay from two files', async () => {
    const { default: createWasmModule } = await import(/* @vite-ignore */ VERIFIER_JS) as { default: () => Promise<GameModule> };
    const module = await createWasmModule();
    const golden = readFileSync(at('tests/replays/courier-3.replay'), 'utf8');
    const decoded = decodeReplay(golden.replace(/^#.*$/gm, ''));
    if (!decoded.ok) throw new Error(decoded.error);
    const level = readFileSync(at('tests/replays/levels/courier-3.level'));

    const game = new module.Game();
    let results: unknown = null;
    game.setLevelCompleteCallback((counts) => { results = { ...counts }; });
    const address = game.levelBuffer(level.length);
    module.HEAPU8.set(level, address);
    expect(game.loadLevel(address, level.length)).toBe(true);
    expect(game.levelHash()).toBe('levelHash' in decoded.replay ? decoded.replay.levelHash : '');
    const play = (runs: ReplayRun[]) => {
      for (const { bits, length } of runs) {
        for (let i = 0; i < length; i++) {
          game.handleInput(bitsToInput(bits));
          game.update(1 / 60);
        }
      }
    };
    play(decoded.replay.runs.slice(0, -1));
    expect(results).toBeNull();
    play(decoded.replay.runs.slice(-1));
    const [, ticks, respawns, collected, collectibles] = /ticks=(\d+) respawns=(\d+) collected=(\d+)\/(\d+)/.exec(golden)!.map(Number);
    expect(results).toEqual({ ticks, respawns, collected, collectibles });
    // A finished level stays finished: more keys change nothing in the counts.
    play([{ bits: INPUT_BIT.left, length: 30 }]);
    expect({ ...game.getResults() }).toEqual({ ticks, respawns, collected, collectibles });
    game.delete();
  });

  it.skipIf(!releaseGameBuilt)('is the same .wasm the game ships, so what it verifies is what was played', () => {
    expect(readFileSync(VERIFIER_WASM).equals(readFileSync(GAME_WASM)), 'the two builds differ: run npm run build:wasm and npm run build:wasm:verifier').toBe(true);
  });
});
