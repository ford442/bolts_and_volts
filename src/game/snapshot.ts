import type { Vec2 } from '../wasm/loader';

import { FRAME } from './frameLayout';

/**
 * Snapshot layout (`FRAME`): generated, with cpp/src/FrameLayout.hpp, from the one spec in scripts/gen-frame-layout.mjs.
 */
export { FRAME };

/** `PlayerState` in cpp/src/Types.hpp. */
export const AnimState = { Idle: 0, Run: 1, Jump: 2, Fall: 3 } as const;
export type AnimState = (typeof AnimState)[keyof typeof AnimState];

/** `AbilityState` in cpp/src/Types.hpp. */
export const AbilityState = { Ready: 0, Active: 1, Cooldown: 2 } as const;

/** `CatState` in cpp/src/Types.hpp. */
export const CatState = { Patrol: 0, Notice: 1, Pounce: 2, Recover: 3, Stunned: 4 } as const;

export interface Box { position: Vec2; size: Vec2; }

/**
 * A box with one state bit: hazard `enabled`, payload `carried`, terminal `used`, door `open`, plate `pressed`, crate
 * `broken`, collectible `collected`. The renderer reads the flag; the simulation owns it.
 */
export interface FlagBox extends Box { flag: boolean; }

export interface CatView extends Box {
  /** `CatState`. */
  state: number;
  facingLeft: boolean;
}

/** The dog the keys are not driving, on a two-dog level. */
export interface DogView {
  position: Vec2;
  size: Vec2;
  anim: PlayerAnimation;
  character: number;
  abilityState: number;
}

/** The run so far (frozen at the goal). Ticks are 1/60 s. */
export interface MissionView { ticks: number; respawns: number; collected: number; }

/** Where a moving platform is this frame. `index` is its position in the level's (valid) platforms. */
export interface MoverView { index: number; position: Vec2; }

export interface ParticleView {
  position: Vec2;
  size: number;
  /** Remaining life as a fraction of its total, 1 → 0. */
  lifeRatio: number;
}

export interface PlayerAnimation {
  state: number;
  frame: number;
  facingLeft: boolean;
}

/**
 * Decoded frame. Built once and refilled in place by `readFrame`, so a steady-state frame allocates
 * nothing. Treat it as valid only until the next `readFrame`.
 */
export interface FrameState {
  player: { position: Vec2; size: Vec2 };
  camera: Vec2;
  anim: PlayerAnimation;
  character: number;
  abilityState: number;
  abilityCooldown: number;
  /** `flag`: enabled (a disabled hazard is harmless). */
  hazards: FlagBox[];
  /** Zero or one entry. `flag`: carried. */
  payloads: FlagBox[];
  /** `flag`: used. */
  terminals: FlagBox[];
  /** `flag`: open. */
  doors: FlagBox[];
  /** `flag`: pressed. */
  plates: FlagBox[];
  /** `flag`: broken (no longer drawn). */
  crates: FlagBox[];
  /** `flag`: collected (no longer drawn). */
  collectibles: FlagBox[];
  /** Ascending platform index. */
  movers: MoverView[];
  /** Indices (into the level's platforms) of broken breakables, ascending. */
  broken: number[];
  cats: CatView[];
  /** Zero or one entry. */
  partners: DogView[];
  mission: MissionView;
  particles: ParticleView[];
  /** Changes when something teleported since an earlier frame (`interpolateFrame` does not blend across it). */
  discontinuity: number;
}

export const createFrameState = (): FrameState => ({
  player: { position: { x: 0, y: 0 }, size: { x: 0, y: 0 } },
  camera: { x: 0, y: 0 },
  anim: { state: AnimState.Idle, frame: 0, facingLeft: false },
  character: 0,
  abilityState: AbilityState.Ready,
  abilityCooldown: 0,
  hazards: [],
  payloads: [],
  terminals: [],
  doors: [],
  plates: [],
  crates: [],
  collectibles: [],
  movers: [],
  broken: [],
  cats: [],
  partners: [],
  mission: { ticks: 0, respawns: 0, collected: 0 },
  particles: [],
  discontinuity: 0,
});

const readFlagBoxes = (data: Float32Array, offset: number, count: number, out: FlagBox[]): number => {
  for (let i = 0; i < count; i++) {
    const o = offset + i * FRAME.ENTITY_STRIDE;
    let box = out[i];
    if (!box) out[i] = box = { position: { x: 0, y: 0 }, size: { x: 0, y: 0 }, flag: false };
    box.position.x = data[o];
    box.position.y = data[o + 1];
    box.size.x = data[o + 2];
    box.size.y = data[o + 3];
    box.flag = data[o + 4] !== 0;
  }
  out.length = count;
  return offset + count * FRAME.ENTITY_STRIDE;
};

/**
 * Decode a snapshot into `out`. `data` must start at the snapshot header (see `viewFrame`).
 * Throws if the buffer is shorter than its own header claims.
 */
export const readFrame = (data: Float32Array, out: FrameState): FrameState => {
  if (data.length < FRAME.HEADER_SIZE) throw new Error(`frame snapshot too short: ${data.length} floats`);
  const particleCount = data[FRAME.PARTICLE_COUNT];
  const hazardCount = data[FRAME.HAZARD_COUNT];
  const payloadCount = data[FRAME.PAYLOAD_COUNT];
  const terminalCount = data[FRAME.TERMINAL_COUNT];
  const moverCount = data[FRAME.MOVER_COUNT];
  const doorCount = data[FRAME.DOOR_COUNT];
  const plateCount = data[FRAME.PLATE_COUNT];
  const crateCount = data[FRAME.CRATE_COUNT];
  const collectibleCount = data[FRAME.COLLECTIBLE_COUNT];
  const brokenCount = data[FRAME.BROKEN_COUNT];
  const catCount = data[FRAME.CAT_COUNT];
  const partnerCount = data[FRAME.PARTNER_COUNT];
  const expected = FRAME.HEADER_SIZE
    + (hazardCount + payloadCount + terminalCount + doorCount + plateCount + crateCount + collectibleCount) * FRAME.ENTITY_STRIDE
    + moverCount * FRAME.MOVER_STRIDE
    + brokenCount * FRAME.BROKEN_STRIDE
    + catCount * FRAME.CAT_STRIDE
    + partnerCount * FRAME.DOG_STRIDE
    + particleCount * FRAME.PARTICLE_STRIDE;
  if (data.length < expected) throw new Error(`frame snapshot truncated: ${data.length} < ${expected} floats`);

  out.player.position.x = data[FRAME.PLAYER_X];
  out.player.position.y = data[FRAME.PLAYER_Y];
  out.player.size.x = data[FRAME.PLAYER_W];
  out.player.size.y = data[FRAME.PLAYER_H];
  out.camera.x = data[FRAME.CAMERA_X];
  out.camera.y = data[FRAME.CAMERA_Y];
  out.anim.state = data[FRAME.ANIM_STATE];
  out.anim.frame = data[FRAME.ANIM_FRAME];
  out.anim.facingLeft = data[FRAME.FACING_LEFT] !== 0;
  out.character = data[FRAME.CHARACTER];
  out.abilityState = data[FRAME.ABILITY_STATE];
  out.abilityCooldown = data[FRAME.ABILITY_COOLDOWN];
  out.mission.ticks = data[FRAME.MISSION_TICKS];
  out.mission.respawns = data[FRAME.MISSION_RESPAWNS];
  out.mission.collected = data[FRAME.MISSION_COLLECTED];
  out.discontinuity = data[FRAME.DISCONTINUITY];

  let offset: number = FRAME.HEADER_SIZE;
  offset = readFlagBoxes(data, offset, hazardCount, out.hazards);
  offset = readFlagBoxes(data, offset, payloadCount, out.payloads);
  offset = readFlagBoxes(data, offset, terminalCount, out.terminals);
  offset = readFlagBoxes(data, offset, doorCount, out.doors);
  offset = readFlagBoxes(data, offset, plateCount, out.plates);
  offset = readFlagBoxes(data, offset, crateCount, out.crates);
  offset = readFlagBoxes(data, offset, collectibleCount, out.collectibles);

  const movers = out.movers;
  for (let i = 0; i < moverCount; i++) {
    const o = offset + i * FRAME.MOVER_STRIDE;
    let m = movers[i];
    if (!m) movers[i] = m = { index: 0, position: { x: 0, y: 0 } };
    m.index = data[o];
    m.position.x = data[o + 1];
    m.position.y = data[o + 2];
  }
  movers.length = moverCount;
  offset += moverCount * FRAME.MOVER_STRIDE;

  const broken = out.broken;
  for (let i = 0; i < brokenCount; i++) broken[i] = data[offset + i * FRAME.BROKEN_STRIDE];
  broken.length = brokenCount;
  offset += brokenCount * FRAME.BROKEN_STRIDE;

  const cats = out.cats;
  for (let i = 0; i < catCount; i++) {
    const o = offset + i * FRAME.CAT_STRIDE;
    let c = cats[i];
    if (!c) cats[i] = c = { position: { x: 0, y: 0 }, size: { x: 0, y: 0 }, state: CatState.Patrol, facingLeft: false };
    c.position.x = data[o];
    c.position.y = data[o + 1];
    c.size.x = data[o + 2];
    c.size.y = data[o + 3];
    c.state = data[o + 4];
    c.facingLeft = data[o + 5] !== 0;
  }
  cats.length = catCount;
  offset += catCount * FRAME.CAT_STRIDE;

  const partners = out.partners;
  for (let i = 0; i < partnerCount; i++) {
    const o = offset + i * FRAME.DOG_STRIDE;
    let d = partners[i];
    if (!d) {
      partners[i] = d = {
        position: { x: 0, y: 0 },
        size: { x: 0, y: 0 },
        anim: { state: AnimState.Idle, frame: 0, facingLeft: false },
        character: 0,
        abilityState: AbilityState.Ready,
      };
    }
    d.position.x = data[o];
    d.position.y = data[o + 1];
    d.size.x = data[o + 2];
    d.size.y = data[o + 3];
    d.anim.state = data[o + 4];
    d.anim.frame = data[o + 5];
    d.anim.facingLeft = data[o + 6] !== 0;
    d.character = data[o + 7];
    d.abilityState = data[o + 8];
  }
  partners.length = partnerCount;
  offset += partnerCount * FRAME.DOG_STRIDE;

  const particles = out.particles;
  for (let i = 0; i < particleCount; i++) {
    const o = offset + i * FRAME.PARTICLE_STRIDE;
    let p = particles[i];
    if (!p) particles[i] = p = { position: { x: 0, y: 0 }, size: 0, lifeRatio: 0 };
    p.position.x = data[o];
    p.position.y = data[o + 1];
    p.size = data[o + 2];
    p.lifeRatio = data[o + 3];
  }
  particles.length = particleCount;
  return out;
};

/**
 * View the snapshot in the wasm heap. Call this every frame and do not keep the result: with
 * ALLOW_MEMORY_GROWTH the heap's ArrayBuffer is replaced (and the old one detached) when memory grows,
 * so `heap` must be the module's *current* HEAPF32.
 */
export const viewFrame = (heap: Float32Array, bytePtr: number, length: number): Float32Array =>
  new Float32Array(heap.buffer, bytePtr, length);
