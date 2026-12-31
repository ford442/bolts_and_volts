import { describe, expect, it } from 'vitest';
import { AnimState, CatState, FRAME, createFrameState, readFrame, viewFrame } from '../../src/game/snapshot';

/** Build a snapshot the way Game::captureFrame lays it out. */
const pack = (opts: {
  hazards?: number[][];
  payloads?: number[][];
  terminals?: number[][];
  doors?: number[][];
  plates?: number[][];
  crates?: number[][];
  collectibles?: number[][];
  movers?: number[][];
  broken?: number[];
  cats?: number[][];
  partners?: number[][];
  particles?: number[][];
  header?: Partial<Record<keyof typeof FRAME, number>>;
}): Float32Array => {
  const blocks = {
    HAZARD_COUNT: opts.hazards ?? [],
    PAYLOAD_COUNT: opts.payloads ?? [],
    TERMINAL_COUNT: opts.terminals ?? [],
    DOOR_COUNT: opts.doors ?? [],
    PLATE_COUNT: opts.plates ?? [],
    CRATE_COUNT: opts.crates ?? [],
    COLLECTIBLE_COUNT: opts.collectibles ?? [],
    MOVER_COUNT: opts.movers ?? [],
    BROKEN_COUNT: (opts.broken ?? []).map((i) => [i]),
    CAT_COUNT: opts.cats ?? [],
    PARTNER_COUNT: opts.partners ?? [],
    PARTICLE_COUNT: opts.particles ?? [],
  } as const;
  const header = new Array(FRAME.HEADER_SIZE).fill(0);
  for (const [key, value] of Object.entries(opts.header ?? {})) header[FRAME[key as keyof typeof FRAME]] = value;
  const body: number[] = [];
  for (const [key, rows] of Object.entries(blocks)) {
    header[FRAME[key as keyof typeof blocks]] = rows.length;
    body.push(...rows.flat());
  }
  return new Float32Array([...header, ...body]);
};

describe('readFrame', () => {
  it('decodes header, entities and particles', () => {
    const data = pack({
      header: { PLAYER_X: 1.5, PLAYER_Y: -2, PLAYER_W: 0.5, PLAYER_H: 0.75, CAMERA_X: 3, CAMERA_Y: 4, ANIM_STATE: AnimState.Fall, ANIM_FRAME: 7, FACING_LEFT: 1, CHARACTER: 1, ABILITY_STATE: 2, ABILITY_COOLDOWN: 0.25 },
      hazards: [[8, -1, 0.75, 0.5, 1], [19, 0, 0.5, 3.5, 0]],
      payloads: [[2, -0.25, 0.5, 0.5, 1]],
      terminals: [[12, 1, 0.5, 0.75, 0]],
      particles: [[1, 2, 0.125, 0.5]],
    });
    const frame = readFrame(data, createFrameState());
    expect(frame.player).toEqual({ position: { x: 1.5, y: -2 }, size: { x: 0.5, y: 0.75 } });
    expect(frame.camera).toEqual({ x: 3, y: 4 });
    expect(frame.anim).toEqual({ state: AnimState.Fall, frame: 7, facingLeft: true });
    expect(frame.character).toBe(1);
    expect(frame.abilityState).toBe(2);
    expect(frame.abilityCooldown).toBe(0.25);
    expect(frame.hazards).toEqual([
      { position: { x: 8, y: -1 }, size: { x: 0.75, y: 0.5 }, flag: true },
      { position: { x: 19, y: 0 }, size: { x: 0.5, y: 3.5 }, flag: false },
    ]);
    expect(frame.payloads).toEqual([{ position: { x: 2, y: -0.25 }, size: { x: 0.5, y: 0.5 }, flag: true }]);
    expect(frame.terminals).toEqual([{ position: { x: 12, y: 1 }, size: { x: 0.5, y: 0.75 }, flag: false }]);
    expect(frame.particles).toEqual([{ position: { x: 1, y: 2 }, size: 0.125, lifeRatio: 0.5 }]);
  });

  it('decodes movers after the terminals and before the particles', () => {
    const frame = readFrame(pack({
      terminals: [[12, 1, 0.5, 0.75, 0]],
      movers: [[2, 8.5, -1.5], [7, 0, 3.25]],
      particles: [[1, 2, 0.125, 0.5]],
    }), createFrameState());
    expect(frame.movers).toEqual([{ index: 2, position: { x: 8.5, y: -1.5 } }, { index: 7, position: { x: 0, y: 3.25 } }]);
    expect(frame.particles).toEqual([{ position: { x: 1, y: 2 }, size: 0.125, lifeRatio: 0.5 }]);
    const out = createFrameState();
    readFrame(pack({ movers: [[0, 1, 1]] }), out);
    readFrame(pack({}), out);
    expect(out.movers).toEqual([]);
    const withMover = pack({ movers: [[0, 1, 1]] });
    expect(() => readFrame(withMover.subarray(0, withMover.length - 1), createFrameState())).toThrow(/truncated/);
  });

  it('reuses objects across frames and shrinks lists', () => {
    const out = createFrameState();
    readFrame(pack({ particles: [[0, 0, 1, 1], [1, 1, 1, 1], [2, 2, 1, 1]] }), out);
    const first = out.particles[0];
    readFrame(pack({ particles: [[9, 9, 1, 1]] }), out);
    expect(out.particles).toHaveLength(1);
    expect(out.particles[0]).toBe(first);
    expect(out.particles[0].position).toEqual({ x: 9, y: 9 });
  });

  it('empties the entity lists when a level without them loads', () => {
    const out = createFrameState();
    readFrame(pack({ hazards: [[0, 0, 1, 1, 1]], payloads: [[0, 0, 1, 1, 0]], terminals: [[0, 0, 1, 1, 0]] }), out);
    readFrame(pack({ particles: [[0, 0, 1, 1]] }), out);
    expect(out.hazards).toEqual([]);
    expect(out.payloads).toEqual([]);
    expect(out.terminals).toEqual([]);
    expect(out.particles).toHaveLength(1);
  });

  it('rejects a buffer shorter than its header claims', () => {
    const data = pack({ particles: [[0, 0, 1, 1]] });
    expect(() => readFrame(data.subarray(0, data.length - 1), createFrameState())).toThrow(/truncated/);
    const withTerminal = pack({ terminals: [[0, 0, 1, 1, 0]] });
    expect(() => readFrame(withTerminal.subarray(0, withTerminal.length - 1), createFrameState())).toThrow(/truncated/);
    expect(() => readFrame(new Float32Array(3), createFrameState())).toThrow(/too short/);
  });

  it('decodes doors, plates, crates, collectibles, broken platforms, cats, the partner and the mission counters', () => {
    const frame = readFrame(pack({
      header: { MISSION_TICKS: 600, MISSION_RESPAWNS: 2, MISSION_COLLECTED: 1 },
      terminals: [[12, 1, 0.5, 0.75, 0]],
      doors: [[4, 0, 0.5, 3, 1]],
      plates: [[2, -1, 1, 0.25, 0]],
      crates: [[6, 0, 1, 1, 0], [7, 0, 1, 1, 1]],
      collectibles: [[9, 2, 0.5, 0.5, 1]],
      movers: [[2, 8.5, -1.5]],
      broken: [3, 5],
      cats: [[10, 0, 0.75, 0.5, CatState.Pounce, 1]],
      partners: [[-3, 0, 0.5, 0.75, AnimState.Run, 2, 1, 1, 2]],
      particles: [[1, 2, 0.125, 0.5]],
    }), createFrameState());
    expect(frame.doors).toEqual([{ position: { x: 4, y: 0 }, size: { x: 0.5, y: 3 }, flag: true }]);
    expect(frame.plates).toEqual([{ position: { x: 2, y: -1 }, size: { x: 1, y: 0.25 }, flag: false }]);
    expect(frame.crates.map((c) => c.flag)).toEqual([false, true]);
    expect(frame.collectibles).toEqual([{ position: { x: 9, y: 2 }, size: { x: 0.5, y: 0.5 }, flag: true }]);
    expect(frame.movers).toEqual([{ index: 2, position: { x: 8.5, y: -1.5 } }]);
    expect(frame.broken).toEqual([3, 5]);
    expect(frame.cats).toEqual([{ position: { x: 10, y: 0 }, size: { x: 0.75, y: 0.5 }, state: CatState.Pounce, facingLeft: true }]);
    expect(frame.partners).toEqual([{
      position: { x: -3, y: 0 },
      size: { x: 0.5, y: 0.75 },
      anim: { state: AnimState.Run, frame: 2, facingLeft: true },
      character: 1,
      abilityState: 2,
    }]);
    expect(frame.mission).toEqual({ ticks: 600, respawns: 2, collected: 1 });
    expect(frame.particles).toEqual([{ position: { x: 1, y: 2 }, size: 0.125, lifeRatio: 0.5 }]);

    const out = createFrameState();
    readFrame(pack({ broken: [1], cats: [[0, 0, 1, 1, 0, 0]], partners: [[0, 0, 1, 1, 0, 0, 0, 1, 0]] }), out);
    readFrame(pack({}), out);
    expect(out.broken).toEqual([]);
    expect(out.cats).toEqual([]);
    expect(out.partners).toEqual([]);
    const withPartner = pack({ partners: [[0, 0, 1, 1, 0, 0, 0, 1, 0]] });
    expect(() => readFrame(withPartner.subarray(0, withPartner.length - 1), createFrameState())).toThrow(/truncated/);
  });

  it('carries no static geometry: the body starts with the entities, and slot 27 is the discontinuity counter', () => {
    // Platforms and goals are uploaded once with loadLevel (SceneAssets in src/game/loop.ts), not every frame.
    expect(Object.keys(FRAME)).not.toContain('PLATFORM_COUNT');
    expect(Object.keys(FRAME)).not.toContain('GOAL_COUNT');
    expect(Object.keys(FRAME)).not.toContain('BOX_STRIDE');
    const data = pack({ hazards: [[8, -1, 0.75, 0.5, 1]] });
    expect(data.length).toBe(FRAME.HEADER_SIZE + FRAME.ENTITY_STRIDE);
    data[FRAME.DISCONTINUITY] = 99; // a header slot, so it must not shift the body
    const frame = readFrame(data, createFrameState());
    expect(frame.discontinuity).toBe(99);
    expect(frame).not.toHaveProperty('platforms');
    expect(frame).not.toHaveProperty('goals');
    expect(frame.hazards).toEqual([{ position: { x: 8, y: -1 }, size: { x: 0.75, y: 0.5 }, flag: true }]);
  });
});

describe('viewFrame', () => {
  it('views the snapshot at its byte offset in the heap', () => {
    const heap = new Float32Array(64);
    const snapshot = pack({ header: { PLAYER_X: 42 } });
    heap.set(snapshot, 8);
    const view = viewFrame(heap, 8 * 4, snapshot.length);
    expect(view.buffer).toBe(heap.buffer);
    expect(readFrame(view, createFrameState()).player.position.x).toBe(42);
  });
});
