import { describe, expect, it } from 'vitest';
import { AbilityState, AnimState } from '../../src/game/snapshot';
import { animationForState, animationMap, ENTITY_ATLAS_RECTS } from '../../src/gl/renderer';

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
