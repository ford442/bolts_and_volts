import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXED_STEP, MAX_STEPS_PER_FRAME, advanceAccumulator, applyMovers, startGameLoop, type GameLoopOptions, type LoopRenderer } from '../../src/game/loop';
import { FRAME, createFrameState } from '../../src/game/snapshot';
import { VIEW_WORLD_WIDTH } from '../../src/lib/authoring';
import type { ContextStatus } from '../../src/gl/context';
import type { Scene } from '../../src/gl/scene';
import type { TextureObject } from '../../src/gl/textures';

/** Feed frame durations (ms) through the accumulator; return the step count of each frame. */
const run = (framesMs: number[], onStep: () => void = () => {}): number[] => {
  let acc = 0;
  return framesMs.map((ms) => {
    const r = advanceAccumulator(acc, ms / 1000);
    acc = r.accumulator;
    for (let i = 0; i < r.steps; i++) onStep();
    return r.steps;
  });
};

describe('applyMovers', () => {
  it('moves the indexed platforms in place and ignores indices past the end', () => {
    const platforms = [
      { position: { x: 0, y: 0 }, size: { x: 4, y: 0.2 } },
      { position: { x: 8, y: -1.6 }, size: { x: 2, y: 0.2 } },
    ];
    const moving = platforms[1];
    applyMovers([{ index: 1, position: { x: 9.25, y: -1.5 } }, { index: 5, position: { x: 1, y: 1 } }], platforms);
    expect(platforms[1]).toBe(moving);
    expect(platforms).toEqual([
      { position: { x: 0, y: 0 }, size: { x: 4, y: 0.2 } },
      { position: { x: 9.25, y: -1.5 }, size: { x: 2, y: 0.2 } },
    ]);
  });
});

describe('advanceAccumulator', () => {
  it('runs one tick per 60 Hz frame', () => {
    expect(run(new Array(10).fill(1000 / 60))).toEqual(new Array(10).fill(1));
  });

  it('runs a tick every other frame at 120 Hz', () => {
    expect(run(new Array(6).fill(1000 / 120))).toEqual([0, 1, 0, 1, 0, 1]);
  });

  it('catches up after a short hitch instead of dropping time', () => {
    expect(run([1000 / 60, 50, 1000 / 60])).toEqual([1, 3, 1]);
  });

  it(`caps at ${MAX_STEPS_PER_FRAME} ticks and drops the backlog after a long stall`, () => {
    const r = advanceAccumulator(0, 5);
    expect(r).toEqual({ steps: MAX_STEPS_PER_FRAME, accumulator: 0 });
  });

  it('ignores negative elapsed time', () => {
    expect(advanceAccumulator(0.01, -1)).toEqual({ steps: 0, accumulator: 0.01 });
  });

  it('runs no ticks while paused, banks none of the time, and keeps the leftover from before', () => {
    expect(advanceAccumulator(0.005, 5, true)).toEqual({ steps: 0, accumulator: 0.005 });
    // Resuming does not replay the paused time: the first frame back is a normal one.
    expect(advanceAccumulator(0.005, 1000 / 60 / 1000, false).steps).toBe(1);
  });

  it('keeps the leftover below one tick', () => {
    const r = advanceAccumulator(0, FIXED_STEP * 2.5);
    expect(r.steps).toBe(2);
    expect(r.accumulator).toBeCloseTo(FIXED_STEP * 0.5, 12);
  });
});

describe('jump height under fixed step', () => {
  // A jump integrated like Game::update (semi-implicit Euler with apex hang time). Its apex depends on dt,
  // so it only matches across frame pacings if every tick uses the same dt.
  const simulateApex = (framesMs: number[]): number => {
    let y = 0;
    let vy = 6.2;
    let apex = 0;
    run(framesMs, () => {
      const gravityMult = Math.abs(vy) < 1.8 ? 0.45 : 1.0;
      vy += -9.8 * 2.5 * gravityMult * FIXED_STEP;
      y += vy * FIXED_STEP;
      apex = Math.max(apex, y);
    });
    return apex;
  };

  it('a tab hitch mid-jump does not change the apex', () => {
    const steady = new Array(90).fill(1000 / 60);
    const hitched = [...new Array(10).fill(1000 / 60), 1000 / 60 * 3, ...new Array(77).fill(1000 / 60)];
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    expect(sum(hitched)).toBeCloseTo(sum(steady), 6);
    expect(simulateApex(hitched)).toBe(simulateApex(steady));
  });

  it('display rate does not change the apex', () => {
    expect(simulateApex(new Array(180).fill(1000 / 120))).toBe(simulateApex(new Array(90).fill(1000 / 60)));
  });
});

describe('startGameLoop and WebGL context loss', () => {
  // A hand-driven requestAnimationFrame: `frame(ms)` runs whatever callback is pending at that timestamp.
  let pending: FrameRequestCallback | null = null;
  const installRaf = () => {
    pending = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  };
  const frame = (ms: number) => {
    const cb = pending;
    pending = null;
    cb?.(ms);
  };
  afterEach(() => vi.unstubAllGlobals());

  const setup = (extra: Partial<GameLoopOptions> = {}) => {
    installRaf();
    let lost = false;
    const listeners = new Set<(status: ContextStatus) => void>();
    const emit = (status: ContextStatus) => { lost = status === 'lost'; for (const l of listeners) l(status); };
    const renderer = {
      draws: 0,
      drawScene(_scene: Scene) { this.draws++; },
      isContextLost: () => lost,
      onContextChange: (l: (status: ContextStatus) => void) => { listeners.add(l); return () => listeners.delete(l); },
    };
    const heap = new Float32Array(FRAME.HEADER_SIZE);
    const game = { updates: 0, handleInput() {}, update() { this.updates++; }, captureFrame: () => FRAME.HEADER_SIZE, framePtr: () => 0 };
    const texture = {} as TextureObject;
    const options = {
      module: { HEAPF32: heap },
      game,
      renderer: renderer as unknown as LoopRenderer,
      input: { poll: () => 0, discard() {} },
      assets: { playerTexture: texture, platformTexture: texture, backgroundLayers: [], decorLayers: { distant: [], mid: [], foreground: [] }, platforms: [], platformVisualFlags: [], goals: [], launchers: [] },
      ...extra,
    } as unknown as GameLoopOptions;
    const stop = startGameLoop(options);
    return { renderer, game, emit, stop, listeners, heap };
  };

  it('passes the snapshot animation frame, ability and character directly to the renderer', () => {
    const { renderer, heap, stop } = setup();
    // The loop reuses one Scene object, so copy what each call saw.
    const seen: unknown[] = [];
    renderer.drawScene = (scene: Scene) => {
      seen.push({ animation: { ...scene.player.animation }, abilityState: scene.player.abilityState, character: scene.player.character });
    };
    heap[FRAME.ANIM_STATE] = 3;
    heap[FRAME.ANIM_FRAME] = 7;
    heap[FRAME.ABILITY_STATE] = 1;
    heap[FRAME.CHARACTER] = 1;
    frame(0);
    expect(seen[0]).toEqual({ animation: { state: 3, frame: 7, facingLeft: false }, abilityState: 1, character: 1 });
    heap[FRAME.ABILITY_STATE] = 2;
    heap[FRAME.CHARACTER] = 0;
    frame(1000 / 60);
    expect(seen[1]).toMatchObject({ abilityState: 2, character: 0 });
    stop();
  });

  it('stops drawing and ticking while the context is lost, and resumes on restore without replaying the gap', () => {
    const { renderer, game, emit, stop, listeners } = setup();
    frame(0);
    frame(1000 / 60);
    expect(renderer.draws).toBe(2);
    expect(game.updates).toBe(1);

    emit('lost');
    expect(pending).toBeNull(); // no frame is scheduled while lost
    frame(10_000);
    expect(renderer.draws).toBe(2);

    emit('restored');
    expect(pending).not.toBeNull();
    frame(60_000); // first frame after restore: fresh clock, so the minute spent lost runs no ticks
    expect(renderer.draws).toBe(3);
    expect(game.updates).toBe(1);
    frame(60_000 + 1000 / 60);
    expect(game.updates).toBe(2);

    stop();
    expect(pending).toBeNull();
    expect(listeners.size).toBe(0);
    emit('restored'); // a restore after stop must not restart the loop
    expect(pending).toBeNull();
  });

  it('a paused frame runs zero updates and zero input steps, still draws, and resuming does not replay the gap', () => {
    let paused = false;
    const { renderer, game, stop } = setup({ paused: () => paused });
    const inputs = { count: 0 };
    game.handleInput = () => { inputs.count++; };
    frame(0);
    frame(1000 / 60);
    expect(game.updates).toBe(1);
    expect(inputs.count).toBe(1);

    paused = true;
    frame(2000 / 60);
    frame(10_000);   // a long pause
    frame(20_000);
    expect(game.updates).toBe(1);
    expect(inputs.count).toBe(1);
    expect(renderer.draws).toBe(5);  // the last snapshot is still drawn every frame

    paused = false;
    frame(20_000 + 1000 / 60);  // the first frame back: one tick, not a catch-up burst
    expect(game.updates).toBe(2);
    stop();
  });

  it('stops ticking mid-frame when a tick pauses the game (level complete)', () => {
    let paused = false;
    const { game, stop } = setup({ paused: () => paused });
    const update = game.update.bind(game);
    game.update = () => { update(); paused = true; };  // e.g. the level-complete callback
    frame(0);
    frame(4000 / 60);  // four ticks are due
    expect(game.updates).toBe(1);
    stop();
  });

  it('reads the pads once per frame before the ticks, polls the keys per tick, and tells the recorder what each tick ran', () => {
    const order: string[] = [];
    const keys = [2, 6, 0];
    const { game, stop } = setup({
      pollInputs: () => order.push('pollInputs'),
      input: { poll: () => { order.push('poll'); return keys.shift() ?? 0; }, discard() {} },
      beforeTick: (bits: number) => order.push(`beforeTick ${bits}`),
    });
    const inputs: unknown[] = [];
    game.handleInput = ((input: unknown) => { order.push('handleInput'); inputs.push({ ...(input as object) }); }) as never;
    game.update = () => { order.push('update'); };
    frame(0);
    order.length = 0;
    frame(2000 / 60); // two ticks are due
    expect(order).toEqual([
      'pollInputs',
      'poll', 'beforeTick 2', 'handleInput', 'update',
      'poll', 'beforeTick 6', 'handleInput', 'update',
    ]);
    expect(inputs).toEqual([
      { left: false, right: true, jump: false, abilityKey: false, swap: false },
      { left: false, right: true, jump: true, abilityKey: false, swap: false },
    ]);
    stop();
  });

  it('drops latched presses while paused (a swap tapped on the pause screen is not played on resume), and still reads the pads', () => {
    let paused = true;
    const discards = { count: 0 };
    const pads = { count: 0 };
    const { stop } = setup({
      paused: () => paused,
      pollInputs: () => { pads.count++; },
      input: { poll: () => 0, discard: () => { discards.count++; } },
    });
    frame(0);
    frame(1000 / 60);
    expect(discards.count).toBe(2);
    expect(pads.count).toBe(2);
    paused = false;
    frame(2000 / 60);
    expect(discards.count).toBe(2);
    stop();
  });

  it('steps the ghost after every tick, reads it once per frame, and draws its dogs', () => {
    const ticks = { count: 0 };
    const ghostFrame = createFrameState();
    ghostFrame.partners.length = 0;
    const { renderer, stop } = setup({ ghost: { tick: () => { ticks.count++; }, capture: () => ghostFrame } });
    const seen: number[] = [];
    renderer.drawScene = (scene: Scene) => { seen.push(scene.ghosts.length); };
    frame(0);
    frame(3000 / 60); // three ticks
    expect(ticks.count).toBe(3);
    expect(seen).toEqual([1, 1]);
    stop();
  });

  it('draws no ghost when there is none, or when it stops showing', () => {
    let show = true;
    const ghostFrame = createFrameState();
    const { renderer, stop } = setup({ ghost: { tick() {}, capture: () => (show ? ghostFrame : null) } });
    const seen: number[] = [];
    renderer.drawScene = (scene: Scene) => { seen.push(scene.ghosts.length); };
    frame(0);
    show = false;
    frame(1000 / 60);
    expect(seen).toEqual([1, 0]);
    stop();
  });

  it('lets decorate replace the scene each frame, and puts the snapshot back the frame after', () => {
    let decorating = true;
    const quads = [{ x: 1, y: 2, w: 3, h: 4, color: 0xff0000ff }];
    const camera = { x: 40, y: 5 };
    const { renderer, heap, stop } = setup({
      decorate: (scene) => {
        if (!decorating) return;
        scene.camera = camera;
        scene.viewWidth = 60;
        scene.quads = quads;
        scene.partners = [];
      },
    });
    const seen: { camera: { x: number; y: number }; viewWidth: number; quads: number }[] = [];
    renderer.drawScene = (scene: Scene) => { seen.push({ camera: { ...scene.camera }, viewWidth: scene.viewWidth, quads: scene.quads.length }); };
    heap[FRAME.CAMERA_X] = 3;
    frame(0);
    expect(seen[0]).toEqual({ camera: { x: 40, y: 5 }, viewWidth: 60, quads: 1 });
    expect(camera).toEqual({ x: 40, y: 5 }); // the decorator's own objects are not written to
    decorating = false;
    frame(1000 / 60);
    expect(seen[1]).toEqual({ camera: { x: 3, y: 0 }, viewWidth: VIEW_WORLD_WIDTH, quads: 0 });
    stop();
  });

  it('a frame already scheduled when the context is lost does not draw', () => {
    const { renderer, emit, stop } = setup();
    frame(0);
    const scheduled = pending;
    emit('lost');
    scheduled?.(16); // e.g. the browser had already queued it
    expect(renderer.draws).toBe(1);
    stop();
  });
});

describe('startGameLoop interpolation', () => {
  let pending: FrameRequestCallback | null = null;
  afterEach(() => vi.unstubAllGlobals());

  // A sim whose camera moves one unit a tick and teleports when told to.
  const setup = (motion: 'auto' | 'off') => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    const heap = new Float32Array(FRAME.HEADER_SIZE);
    let x = 0;
    let discontinuity = 1;
    const drawn: number[] = [];
    const texture = {} as TextureObject;
    const stop = startGameLoop({
      module: { HEAPF32: heap },
      game: {
        handleInput() {},
        update() { x += 1; },
        captureFrame() { heap[FRAME.CAMERA_X] = x; heap[FRAME.DISCONTINUITY] = discontinuity; return FRAME.HEADER_SIZE; },
        framePtr: () => 0,
      },
      renderer: { drawScene: (scene: Scene) => { drawn.push(scene.camera.x); }, isContextLost: () => false, onContextChange: () => () => {} },
      input: { poll: () => 0, discard() {} },
      assets: { playerTexture: texture, platformTexture: texture, backgroundLayers: [], decorLayers: { distant: [], mid: [], foreground: [] }, platforms: [], platformVisualFlags: [], goals: [], launchers: [] },
      motion: () => motion,
    } as unknown as GameLoopOptions);
    let time = 0;
    const frames = (count: number, hz = 144) => {
      for (let i = 0; i < count; i++) {
        const cb = pending;
        pending = null;
        cb?.((time += 1000 / hz));
      }
    };
    return { drawn, frames, stop, teleport: (to: number) => { x = to; discontinuity++; } };
  };
  const deltas = (values: number[]) => values.slice(1).map((v, i) => v - values[i]);

  it('moves evenly every frame at 144 Hz', () => {
    const loop = setup('auto');
    loop.frames(40);
    loop.drawn.length = 0;
    loop.frames(48);
    for (const delta of deltas(loop.drawn)) expect(delta).toBeCloseTo(60 / 144, 6);
  });

  it('repeats positions at 144 Hz with smoothing off', () => {
    const loop = setup('off');
    loop.frames(40);
    loop.drawn.length = 0;
    loop.frames(48);
    expect(deltas(loop.drawn)).toContain(0);
  });

  it('draws the newest state at 60 Hz', () => {
    const loop = setup('auto');
    loop.frames(40, 60);
    loop.drawn.length = 0;
    loop.frames(10, 60);
    for (const value of loop.drawn) expect(Number.isInteger(value)).toBe(true);
  });

  it('jumps straight to a teleport made between frames', () => {
    const loop = setup('auto');
    loop.frames(40);
    loop.teleport(1000);
    loop.drawn.length = 0;
    loop.frames(6);
    expect(loop.drawn[0]).toBe(1000);
    expect(Math.min(...loop.drawn)).toBeGreaterThanOrEqual(999);
  });
});
