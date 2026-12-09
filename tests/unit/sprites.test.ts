import { describe, expect, it } from 'vitest';
import { AbilityState, AnimState } from '../../src/game/snapshot';
import { animationForState, animationMap, ENTITY_ATLAS_RECTS, footOffset, PLATFORM_TILE_WIDTH, platformTiles } from '../../src/gl/sprites';
import { mipLevels, premultiply } from '../../src/gl/textures';

describe('simulation-driven animation rows', () => {
  it('defines six 64px rows, preserving the idle/run frame counts', () => {
    expect(Object.values(animationMap).map((animation) => animation.row)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Object.values(animationMap).map((animation) => animation.frames)).toEqual([2, 4, 1, 1, 1, 1]);
    for (const animation of Object.values(animationMap)) expect(animation.frameSize).toEqual({ x: 64, y: 64 });
  });

  it.each([
    [AnimState.Idle, animationMap.idle],
    [AnimState.Run, animationMap.run],
    [AnimState.Jump, animationMap.jump],
    [AnimState.Fall, animationMap.fall],
    [999, animationMap.idle],
  ])('selects state %s on a taller sheet', (state, expected) => {
    expect(animationForState(state, AbilityState.Ready, 0, 384)).toBe(expected);
  });

  it.each([AnimState.Idle, AnimState.Run, AnimState.Jump, AnimState.Fall])('active abilities override state %s without a renderer timer', (state) => {
    expect(animationForState(state, AbilityState.Active, 0, 384)).toBe(animationMap.pound);
    expect(animationForState(state, AbilityState.Active, 1, 384)).toBe(animationMap.hover);
    expect(animationForState(state, AbilityState.Active, 999, 384)).toBe(animationMap.pound);
    expect(animationForState(state, AbilityState.Cooldown, 1, 384)).toBe(animationForState(state));
  });

  it('falls back to jump for each missing row on the legacy three-row sheet', () => {
    expect(animationForState(AnimState.Fall, AbilityState.Ready, 0, 192)).toBe(animationMap.jump);
    expect(animationForState(AnimState.Fall, AbilityState.Active, 0, 192)).toBe(animationMap.jump);
    expect(animationForState(AnimState.Jump, AbilityState.Active, 1, 192)).toBe(animationMap.jump);
    expect(animationForState(AnimState.Idle, AbilityState.Ready, 0, 192)).toBe(animationMap.idle);
    expect(animationForState(AnimState.Run, AbilityState.Ready, 0, 192)).toBe(animationMap.run);
  });

  it('checks the selected row independently rather than requiring all six rows', () => {
    expect(animationForState(AnimState.Fall, AbilityState.Ready, 0, 256)).toBe(animationMap.fall);
    expect(animationForState(AnimState.Jump, AbilityState.Active, 0, 320)).toBe(animationMap.pound);
    expect(animationForState(AnimState.Jump, AbilityState.Active, 1, 383)).toBe(animationMap.jump);
  });
});

it('defines six fixed, nonoverlapping 32px entity atlas rectangles', () => {
  expect(Object.values(ENTITY_ATLAS_RECTS)).toEqual(
    Array.from({ length: 6 }, (_, i) => ({ x: i * 32, y: 0, width: 32, height: 32 })),
  );
});

describe('sprite metadata', () => {
  it('lowers a sprite by its frame\'s transparent rows under the feet, scaled to its height', () => {
    expect(footOffset(animationMap.idle, 0, 1)).toBeCloseTo(15 / 64);
    expect(footOffset(animationMap.run, 2, 2)).toBeCloseTo(20 / 64);
    expect(footOffset(animationMap.fall, 0, 1)).toBe(0); // no art yet: no offset
  });

  it('declares a foot value per frame for every row the shipped sheet has', () => {
    for (const animation of [animationMap.idle, animationMap.run, animationMap.jump]) {
      expect(animation.footPx).toHaveLength(animation.frames);
    }
  });

  it('tiles platforms in whole repeats of about PLATFORM_TILE_WIDTH, at least one', () => {
    expect(platformTiles(0.4)).toBe(1);
    expect(platformTiles(PLATFORM_TILE_WIDTH)).toBe(1);
    expect(platformTiles(2.9)).toBe(1);
    expect(platformTiles(3.1)).toBe(2);
    expect(platformTiles(110)).toBe(55);
  });
});

describe('textures', () => {
  it('premultiplies solid colours', () => {
    expect(Array.from(premultiply([255, 0, 0, 128]))).toEqual([128, 0, 0, 128]);
    expect(Array.from(premultiply([0, 255, 255, 170]))).toEqual([0, 170, 170, 170]);
    expect(Array.from(premultiply([10, 20, 30, 255]))).toEqual([10, 20, 30, 255]);
    expect(Array.from(premultiply([200, 200, 200, 0]))).toEqual([0, 0, 0, 0]);
  });

  it('allocates a full mip chain', () => {
    expect(mipLevels(1, 1)).toBe(1);
    expect(mipLevels(512, 512)).toBe(10);
    expect(mipLevels(4096, 720)).toBe(13);
    expect(mipLevels(300, 7)).toBe(9);
  });
});
