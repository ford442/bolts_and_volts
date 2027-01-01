import { AbilityState, AnimState, CatState } from '../game/snapshot';
import type { AnimationName, AtlasFrame } from '../lib/atlasSchema';
import type { TextureObject } from './textures';

/**
 * Which atlas animation shows what, the foot anchor, platform tiling and the tint type. Pure lookups, no GL.
 */

/**
 * Sprite tint: an RGB multiplier applied after the texture sample, with `desaturate` (0..1) first fading the sample
 * toward its own brightness (0 keeps its hue, 1 colours its light and dark with the RGB alone). `NO_TINT` leaves a
 * sprite untouched.
 */
export type Tint = readonly [r: number, g: number, b: number, desaturate: number];
export const NO_TINT: Tint = [1, 1, 1, 0];

/** The loaded sprite atlas: its texture and what is where on it (src/lib/atlasSchema.ts). */
export type Atlas = { texture: TextureObject; animations: Readonly<Record<AnimationName, readonly AtlasFrame[]>> };

/** Simulation-owned ability/state selection. */
export const animationForState = (state: number, abilityState: number = AbilityState.Ready, character = 0): AnimationName => {
  if (abilityState === AbilityState.Active) return character === 1 ? 'dog_hover' : 'dog_pound';
  switch (state) {
    case AnimState.Run: return 'dog_run';
    case AnimState.Jump: return 'dog_jump';
    case AnimState.Fall: return 'dog_fall';
    default: return 'dog_idle';
  }
};

/** A cat by `CatState`: noticing, pouncing and recovering all look alert. */
export const catAnimation = (state: number): AnimationName =>
  state === CatState.Stunned ? 'cat_stunned' : state === CatState.Patrol ? 'cat_patrol' : 'cat_alert';

/** How far (world units) to lower a sprite `height` tall showing `frame`, so its feet meet its box. */
export const footOffset = (frame: AtlasFrame, height: number): number => (frame.foot / frame.h) * height;

/** World width of one repeat of the platform texture. */
export const PLATFORM_TILE_WIDTH = 2;

/**
 * Horizontal repeats of the platform texture over a platform `width` world units wide: a whole number (so both ends
 * finish on a tile edge) of roughly `PLATFORM_TILE_WIDTH`-wide tiles, at least one. The texture keeps its full height
 * over the platform's height.
 */
export const platformTiles = (width: number): number => Math.max(1, Math.round(width / PLATFORM_TILE_WIDTH));
