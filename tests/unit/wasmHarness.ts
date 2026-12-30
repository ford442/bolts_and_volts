import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadSimLevel } from '../../src/game/simLevel';
import { createFrameState, readFrame, viewFrame, type FrameState } from '../../src/game/snapshot';
import { normalizeLevelData } from '../../src/lib/levelData';
import type { Game, GameModule } from '../../src/wasm/loader';

/**
 * The real WASM simulation in Node, for replaying level solutions (tests/unit/levelSolutions.test.ts). It needs the
 * module built by `npm run build:wasm` (`src/wasm/main.js` + `main.wasm`, not committed); `wasmBuilt` is false without
 * it, so those tests skip on a machine with no emsdk. CI builds the module before the unit tests.
 */

const WASM_JS = fileURLToPath(new URL('../../src/wasm/main.js', import.meta.url));
const WASM_BINARY = fileURLToPath(new URL('../../src/wasm/main.wasm', import.meta.url));
export const wasmBuilt = existsSync(WASM_JS) && existsSync(WASM_BINARY);

let modulePromise: Promise<GameModule> | null = null;

/** One module for the whole file: the `.wasm` is instantiated from disk (the glue's own loader expects a browser). */
export const loadNodeWasm = (): Promise<GameModule> => {
  modulePromise ??= (async () => {
    const { default: factory } = await import(/* @vite-ignore */ pathToFileURL(WASM_JS).href);
    const bytes = readFileSync(WASM_BINARY);
    return factory({
      instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
        void WebAssembly.instantiate(bytes, imports).then((result) => done(result.instance, result.module));
        return {};
      },
    }) as Promise<GameModule>;
  })();
  return modulePromise;
};

export const readLevelFile = (file: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../public/levels/${file}`, import.meta.url)), 'utf8'));

export type Keys = { left?: boolean; right?: boolean; jump?: boolean; ability?: boolean; swap?: boolean };

export type RunReport = {
  completed: boolean;
  results: { ticks: number; respawns: number; collected: number; collectibles: number } | null;
  sounds: string[];
  dialogue: number[];
  checkpoints: number[];
};

/**
 * A closed-loop driver: every call runs ticks of the real simulation (`handleInput`, then `update(1/60)`, as the game
 * loop does) and reads the snapshot after each, so a plan can wait on what the simulation shows (a cat's state, a door)
 * instead of on tick counts alone. Deterministic: the same plan always plays out the same way.
 */
export class Bot {
  readonly frame: FrameState = createFrameState();
  readonly report: RunReport = { completed: false, results: null, sounds: [], dialogue: [], checkpoints: [] };
  ticks = 0;
  private readonly game: Game;
  private readonly module: GameModule;
  private readonly maxTicks: number;

  constructor(module: GameModule, level: unknown, maxTicks = 60 * 120) {
    this.module = module;
    this.maxTicks = maxTicks;
    this.game = new module.Game();
    this.game.setSoundCallback((name) => this.report.sounds.push(name));
    this.game.setLevelCompleteCallback((results) => {
      this.report.completed = true;
      this.report.results = { ...results };
    });
    this.game.setDialogueCallback((index) => this.report.dialogue.push(index));
    this.game.setCheckpointCallback((index) => this.report.checkpoints.push(index));
    if (!loadSimLevel(module, this.game, normalizeLevelData(level).coreLevel)) throw new Error('the module refused the level');
    this.capture();
  }

  dispose(): void {
    this.game.delete();
  }

  get x(): number { return this.frame.player.position.x; }
  get y(): number { return this.frame.player.position.y; }
  get feet(): number { return this.frame.player.position.y - this.frame.player.size.y / 2; }

  /** Run one tick with `keys` held. */
  step(keys: Keys = {}): void {
    if (this.ticks >= this.maxTicks) throw new Error(`plan ran past ${this.maxTicks} ticks (at x ${this.x.toFixed(2)}, y ${this.y.toFixed(2)})`);
    this.game.handleInput({ left: !!keys.left, right: !!keys.right, jump: !!keys.jump, abilityKey: !!keys.ability, swap: !!keys.swap });
    this.game.update(1 / 60);
    this.ticks++;
    this.capture();
  }

  hold(keys: Keys, ticks: number): this {
    for (let i = 0; i < ticks; i++) this.step(keys);
    return this;
  }

  /** Hold `keys` until `done` (checked after each tick); throws after `limit` ticks. */
  until(done: (bot: this) => boolean, keys: Keys = {}, limit = 60 * 20): this {
    for (let i = 0; !done(this); i++) {
      if (i >= limit) throw new Error(`condition not met in ${limit} ticks (at x ${this.x.toFixed(2)}, y ${this.y.toFixed(2)})`);
      this.step(keys);
    }
    return this;
  }

  /** Walk to `x` (within `tolerance`), then let go and settle for a few ticks. */
  walkTo(x: number, tolerance = 0.1, extra: Keys = {}): this {
    const right = x > this.x;
    this.until((bot) => (right ? bot.x >= x - tolerance : bot.x <= x + tolerance), { ...extra, right, left: !right });
    return this.hold({}, 12);
  }

  /** Jump (held for `ticks`), then let go. */
  jump(ticks = 20, extra: Keys = {}): this {
    return this.hold({ ...extra, jump: true }, ticks);
  }

  /** Press the ability key for one tick (an edge), then release. */
  ability(extra: Keys = {}): this {
    this.step({ ...extra, ability: true });
    return this.hold(extra, 1);
  }

  /** C: switch character, or swap dogs on a two-dog level. The key goes down for one tick (a tick input, like every key). */
  swap(): this {
    return this.hold({ swap: true }, 1);
  }

  private capture(): void {
    const length = this.game.captureFrame();
    readFrame(viewFrame(this.module.HEAPF32, this.game.framePtr(), length), this.frame);
  }
}
