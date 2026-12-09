import { AbilityState, AnimState } from '../game/snapshot';

/**
 * Sprite metadata: the player sheet's layout and foot anchors, the entity atlas rectangles, and the tint type. Pure
 * data and lookups, no GL.
 */

/**
 * Sprite tint: an RGB multiplier applied after the texture sample, with `desaturate` (0..1) first fading the sample
 * toward its own brightness (0 keeps its hue, 1 colours its light and dark with the RGB alone). `NO_TINT` leaves a
 * sprite untouched.
 */
export type Tint = readonly [r: number, g: number, b: number, desaturate: number];
export const NO_TINT: Tint = [1, 1, 1, 0];

export type SpriteAnimation = {
  /** Row of the sheet, in frames. */
  row: number;
  frames: number;
  /** Frame size in sheet pixels. */
  frameSize: { x: number; y: number };
  /**
   * Per frame: transparent pixel rows between the lowest opaque pixel (alpha > 10) and the bottom of the frame. The
   * renderer lowers the sprite by that much, so the feet meet the bottom of the collision box. Measured from
   * public/wazzy_spritesheet.png; an e2e test (renderer.spec.ts) fails when they no longer match the sheet, so a row
   * added to the art needs its values here.
   */
  footPx: readonly number[];
};

const FRAME_64 = { x: 64, y: 64 } as const;

/**
 * The player sheet (public/wazzy_spritesheet.png): one row per animation. The shipped sheet has rows 0-2 only; the
 * missing rows fall back to jump (`animationForState`), so their `footPx` is empty until the art exists.
 */
export const animationMap = {
  idle: { row: 0, frames: 2, frameSize: FRAME_64, footPx: [15, 14] },
  run: { row: 1, frames: 4, frameSize: FRAME_64, footPx: [13, 11, 10, 10] },
  jump: { row: 2, frames: 1, frameSize: FRAME_64, footPx: [9] },
  fall: { row: 3, frames: 1, frameSize: FRAME_64, footPx: [] },
  pound: { row: 4, frames: 1, frameSize: FRAME_64, footPx: [] },
  hover: { row: 5, frames: 1, frameSize: FRAME_64, footPx: [] },
} as const satisfies Record<string, SpriteAnimation>;

/** Simulation-owned ability/state selection. Legacy three-row sheets reuse jump for missing aerial art. */
export const animationForState = (
  state: number,
  abilityState: number = AbilityState.Ready,
  character = 0,
  textureHeight = Infinity,
): SpriteAnimation => {
  let animation: SpriteAnimation;
  if (abilityState === AbilityState.Active) {
    animation = character === 1 ? animationMap.hover : animationMap.pound;
  } else {
    switch (state) {
      case AnimState.Run: animation = animationMap.run; break;
      case AnimState.Jump: animation = animationMap.jump; break;
      case AnimState.Fall: animation = animationMap.fall; break;
      default: animation = animationMap.idle;
    }
  }
  return (animation.row + 1) * animation.frameSize.y <= textureHeight ? animation : animationMap.jump;
};

/** How far (world units) to lower a sprite `height` tall showing `frame` of `animation`, so its feet meet its box. */
export const footOffset = (animation: SpriteAnimation, frame: number, height: number): number =>
  ((animation.footPx[frame] ?? 0) / animation.frameSize.y) * height;

/** Fixed top-left pixel rectangles in entities.png (six 32px tiles, left to right). */
export const ENTITY_ATLAS_RECTS = {
  hazard: { x: 0, y: 0, width: 32, height: 32 },
  hazardOff: { x: 32, y: 0, width: 32, height: 32 },
  payload: { x: 64, y: 0, width: 32, height: 32 },
  payloadCarried: { x: 96, y: 0, width: 32, height: 32 },
  terminal: { x: 128, y: 0, width: 32, height: 32 },
  terminalUsed: { x: 160, y: 0, width: 32, height: 32 },
} as const;
export type EntityAtlasState = keyof typeof ENTITY_ATLAS_RECTS;

/** World width of one repeat of the platform texture. */
export const PLATFORM_TILE_WIDTH = 2;

/**
 * Horizontal repeats of the platform texture over a platform `width` world units wide: a whole number (so both ends
 * finish on a tile edge) of roughly `PLATFORM_TILE_WIDTH`-wide tiles, at least one. The texture keeps its full height
 * over the platform's height.
 */
export const platformTiles = (width: number): number => Math.max(1, Math.round(width / PLATFORM_TILE_WIDTH));
