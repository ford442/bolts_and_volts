import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AbilityState, AnimState, CatState } from '../../src/game/snapshot';
import { animationForState, catAnimation, footOffset, PLATFORM_TILE_WIDTH, platformTiles } from '../../src/gl/sprites';
import { mipLevels, premultiply } from '../../src/gl/textures';
import { ANIMATION_NAMES, parseAtlas } from '../../src/lib/atlasSchema';
// @ts-expect-error: a plain script with no types
import { buildAtlas, formatAtlasJson, IMAGE_PATH, readRgba } from '../../scripts/pack_atlas.mjs';

const shipped = readFileSync(fileURLToPath(new URL('../../public/atlas.json', import.meta.url)), 'utf8');

describe('animation selection', () => {
  it.each([
    [AnimState.Idle, 'dog_idle'], [AnimState.Run, 'dog_run'], [AnimState.Jump, 'dog_jump'], [AnimState.Fall, 'dog_fall'], [999, 'dog_idle'],
  ])('state %i is %s', (state, name) => {
    expect(animationForState(state, AbilityState.Ready, 0)).toBe(name);
    expect(animationForState(state, AbilityState.Cooldown, 1)).toBe(name);
  });

  it('shows the active ability of the character', () => {
    expect(animationForState(AnimState.Fall, AbilityState.Active, 0)).toBe('dog_pound');
    expect(animationForState(AnimState.Jump, AbilityState.Active, 1)).toBe('dog_hover');
  });

  it('picks a cat by its state', () => {
    expect([CatState.Patrol, CatState.Notice, CatState.Pounce, CatState.Recover, CatState.Stunned].map(catAnimation))
      .toEqual(['cat_patrol', 'cat_alert', 'cat_alert', 'cat_alert', 'cat_stunned']);
  });
});

describe('the shipped atlas', () => {
  it('has every animation, with a frame for each pose the simulation steps through', () => {
    const atlas = parseAtlas(JSON.parse(shipped));
    expect(Object.keys(atlas.animations)).toEqual([...ANIMATION_NAMES]);
    expect([atlas.animations.dog_idle.length, atlas.animations.dog_run.length]).toEqual([2, 4]);
  });

  it('is what packing art/source/atlas gives (npm run pack:atlas after changing a source)', async () => {
    const built = await buildAtlas();
    expect(shipped).toBe(formatAtlasJson(built.json));
    const image = await readRgba(IMAGE_PATH);
    expect([image.width, image.height]).toEqual([built.width, built.height]);
    expect(Buffer.compare(image.data, built.data)).toBe(0);
  });

  it('is refused when a frame is missing or outside the image', () => {
    const missing = JSON.parse(shipped);
    delete missing.animations.crate;
    expect(() => parseAtlas(missing)).toThrow();
    const outside = JSON.parse(shipped);
    outside.animations.crate[0].x = outside.width;
    expect(() => parseAtlas(outside)).toThrow(/outside the image/);
  });
});

describe('sprite metadata', () => {
  it('lowers a sprite by its frame\'s transparent rows under the feet, scaled to its height', () => {
    const frame = { x: 0, y: 0, w: 64, h: 64, foot: 16 };
    expect(footOffset(frame, 1)).toBe(0.25);
    expect(footOffset(frame, 2)).toBe(0.5);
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
