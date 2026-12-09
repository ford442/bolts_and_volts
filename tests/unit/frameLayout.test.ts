import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script without types
import { LAYOUT, OUTPUTS } from '../../scripts/gen-frame-layout.mjs';
import { FRAME } from '../../src/game/snapshot';

type Output = { path: string; render: () => string };
type Slot = [name: string, index: number, doc?: string];

describe('frame layout', () => {
  it('cpp/src/FrameLayout.hpp and src/game/frameLayout.ts are what scripts/gen-frame-layout.mjs writes', () => {
    for (const { path, render } of OUTPUTS as Output[]) {
      expect(readFileSync(path, 'utf8'), `${path} is stale: run node scripts/gen-frame-layout.mjs`).toBe(render());
    }
  });

  it('header slots are distinct and inside the header', () => {
    const slots = (LAYOUT.header as Slot[]).map(([, index]) => index);
    expect(new Set(slots).size).toBe(slots.length);
    for (const index of slots) expect(index).toBeLessThan(FRAME.HEADER_SIZE);
  });
});
