import { describe, expect, it } from 'vitest';
import { interpolateFrame, interpolationAlpha, RefreshDetector } from '../../src/game/interpolation';
import { createFrameState, type FrameState } from '../../src/game/snapshot';
import { FIXED_STEP } from '../../src/game/timing';

const state = (x: number, discontinuity = 1): FrameState => {
  const s = createFrameState();
  s.discontinuity = discontinuity;
  const box = () => ({ position: { x, y: x * 2 }, size: { x: 1, y: 1 }, flag: false });
  s.camera = { x, y: 0 };
  s.player.position = { x, y: 1 };
  s.hazards = [box()];
  s.crates = [box()];
  s.payloads = [box()];
  s.cats = [{ position: { x, y: 0 }, size: { x: 1, y: 1 }, state: 0, facingLeft: false }];
  s.movers = [{ index: 3, position: { x, y: 0 } }];
  s.partners = [{ position: { x, y: 0 }, size: { x: 1, y: 1 }, anim: { state: 0, frame: 0, facingLeft: false }, character: 1, abilityState: 0 }];
  s.particles = [{ position: { x, y: 0 }, size: 1, lifeRatio: 1 }];
  return s;
};

const positions = (s: FrameState) => [s.camera, s.player.position, s.hazards[0].position, s.crates[0].position, s.payloads[0].position,
  s.cats[0].position, s.movers[0].position, s.partners[0].position].map((p) => p.x);

describe('interpolateFrame', () => {
  it('draws alpha of the way from the previous state to the current one, particles excepted', () => {
    const current = state(10);
    interpolateFrame(state(8), current, 0.25);
    expect(positions(current)).toEqual(new Array(8).fill(8.5));
    expect(current.particles[0].position.x).toBe(10);
  });

  it('leaves a still object exactly where it is', () => {
    const current = state(0.1 + 0.2);
    interpolateFrame(state(0.1 + 0.2), current, 0.7);
    expect(positions(current)).toEqual(new Array(8).fill(0.1 + 0.2));
  });

  it('smears nothing across a discontinuity', () => {
    const current = state(100, 2);
    interpolateFrame(state(0, 1), current, 0.5);
    expect(positions(current)).toEqual(new Array(8).fill(100));
  });

  it('keeps the current position of anything the previous state did not have', () => {
    const previous = state(0);
    previous.cats = [];
    const current = state(4);
    interpolateFrame(previous, current, 0.5);
    expect(current.cats[0].position.x).toBe(4);
    expect(current.camera.x).toBe(2);
  });
});

describe('interpolationAlpha', () => {
  it('is the fraction of a tick in the accumulator, clamped', () => {
    expect(interpolationAlpha(0)).toBe(0);
    expect(interpolationAlpha(FIXED_STEP / 4)).toBeCloseTo(0.25, 12);
    expect(interpolationAlpha(FIXED_STEP * 2)).toBe(1);
    expect(interpolationAlpha(-1)).toBe(0);
  });
});

describe('RefreshDetector', () => {
  const feed = (detector: RefreshDetector, hz: number, count: number) => {
    for (let i = 0; i < count; i++) detector.sample(1 / hz);
  };

  it.each([[60, false], [30, false], [75, true], [120, true], [144, true], [240, true]])('at %i Hz is %s', (hz, high) => {
    const detector = new RefreshDetector();
    feed(detector, hz, 40);
    expect(detector.isHighRefresh()).toBe(high);
  });

  it('waits for enough samples, ignores hitches and follows a window moving between displays', () => {
    const detector = new RefreshDetector();
    feed(detector, 144, 9);
    expect(detector.isHighRefresh()).toBe(false);
    feed(detector, 144, 1);
    detector.sample(0);
    for (let i = 0; i < 100; i++) detector.sample(2);
    expect(detector.isHighRefresh()).toBe(true);
    feed(detector, 60, 30);
    expect(detector.isHighRefresh()).toBe(false);
  });
});
