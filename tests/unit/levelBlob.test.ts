import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain .mjs script without types
import { LAYOUT, OUTPUTS } from '../../scripts/gen-level-blob.mjs';
import { LEVEL_BLOB as B, LEVEL_BLOB_LISTS } from '../../src/lib/levelBlob';
import { normalizeLevelData, type CoreLevel } from '../../src/lib/levelData';
import { encodeLevel } from '../../src/lib/levelEncoder';
import { FULL_LEVEL } from './levelCorpus';

/**
 * The TypeScript half of the level format (docs/architecture/level-blob.md). That C++ reads the same level out of these
 * bytes is checked where both sides run: tests/native/level_tests.cpp and tests/unit/levelHash.test.ts.
 */

type Output = { path: string; render: () => string };

const box = (x = 0, y = 0, w = 1, h = 1) => ({ position: { x, y }, size: { x: w, y: h } });
const level = (extra: Partial<CoreLevel> = {}): CoreLevel => ({ platforms: [box(0, -1, 10, 0.5)], ...extra });
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const same = (a: CoreLevel, b: CoreLevel): boolean => hex(encodeLevel(a)) === hex(encodeLevel(b));

describe('level blob layout', () => {
  it('cpp/src/sim/LevelBlob.hpp and src/lib/levelBlob.ts are what scripts/gen-level-blob.mjs writes', () => {
    for (const { path, render } of OUTPUTS as Output[]) {
      expect(readFileSync(path, 'utf8'), `${path} is stale: run node scripts/gen-level-blob.mjs`).toBe(render());
    }
  });

  it('every record starts with its box, and the flags of one word do not overlap', () => {
    for (const [name, fields] of LAYOUT.records as [string, string[]][]) expect(fields.slice(0, 4), name).toEqual(['X', 'Y', 'W', 'H']);
    for (const word of ['LEVEL_', 'PLATFORM_', 'PLATE_', 'CAT_']) {
      const bits = (LAYOUT.flags as [string, number][]).filter(([name]) => name.startsWith(word)).map(([, bit]) => bit);
      expect(bits.length).toBeGreaterThan(0);
      expect(bits.reduce((sum, bit) => sum + bit, 0)).toBe(2 ** bits.length - 1);
    }
  });
});

describe('encodeLevel', () => {
  it('writes the documented bytes', () => {
    // Written out from docs/architecture/level-blob.md, not from the encoder.
    const f = (value: number): string => { const b = Buffer.alloc(4); b.writeFloatLE(value); return b.toString('hex'); };
    const u = (value: number): string => { const b = Buffer.alloc(4); b.writeUInt32LE(value); return b.toString('hex'); };
    const zeros = (words: number): string => '00000000'.repeat(words);
    const counts = [1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0];
    const expected = [
      Buffer.from('BVlv').toString('hex'), u(1), u(128 + 40 + 32 + 20 + 4 + 8), u(1 | 16),
      f(0.1), f(-2), zeros(2), zeros(4), zeros(4), f(-9), f(0.75), f(0.8),
      ...counts.map(u), u(1),
      f(0), f(-1), f(10), f(0.5), u(1 | 4), f(1), f(2), f(3), f(4), f(5),
      f(6), f(7), f(1), f(1), u(1), f(6), f(6), f(0),
      f(8), f(9), f(1), f(1), u(1),
      u(5), Buffer.from('laser').toString('hex'), '000000',
    ].join('');
    expect(hex(encodeLevel({
      name: 'not in it',
      spawn: { x: 0.1, y: -2 },
      killY: -9,
      platforms: [{ ...box(0, -1, 10, 0.5), oneWay: true, patrol: { x0: 1, y0: 2, x1: 3, y1: 4, speed: 5 } }],
      hazards: [{ ...box(6, 7), id: 'laser' }],
      terminals: [{ ...box(8, 9), target: 'laser' }],
    }))).toBe(expected);
  });

  it('puts the lists in the order of the table, with their counts and lengths', () => {
    const full = normalizeLevelData(FULL_LEVEL).coreLevel;
    const view = new DataView(encodeLevel(full).buffer);
    LEVEL_BLOB_LISTS.forEach(({ key }, i) => expect(view.getUint32(B.H_PLATFORM_COUNT + 4 * i, true), key).toBe(full[key]?.length));
    expect(view.getUint32(B.H_SIZE, true)).toBe(view.byteLength);
    expect(view.byteLength % 4).toBe(0);
  });

  it('is the same for levels that are the same to the simulation', () => {
    expect(same(level(), level({ name: 'A', description: 'B' }))).toBe(true);
    expect(same(level(), level({ goals: [], camera: {} }))).toBe(true);
    expect(same(level(), level({ camera: { followY: false, verticalDeadzone: 0.75, lookAheadY: 0.8 } }))).toBe(true);
    // The nearest float32 is what the simulation computes with.
    expect(same(level({ killY: 0.1 }), level({ killY: Math.fround(0.1) }))).toBe(true);
    expect(same(level({ hazards: [box(3)] }), level({ hazards: [{ ...box(3), patrol: { x0: 3, x1: 3, speed: 0 } }] }))).toBe(true);
    expect(same(level({ cats: [box(3)] }), level({ cats: [{ ...box(3), patrol: { x0: 3, x1: 3, speed: 0 } }] }))).toBe(true);
  });

  it('differs for every value of a level that C++ reads', () => {
    const full = normalizeLevelData(FULL_LEVEL).coreLevel;
    const before = hex(encodeLevel(full));
    let leaves = 0;
    const visit = (node: Record<string, unknown>, path: string): void => {
      for (const [key, value] of Object.entries(node)) {
        if (typeof value === 'object' && value !== null) {
          visit(value as Record<string, unknown>, `${path}.${key}`);
          continue;
        }
        leaves++;
        node[key] = typeof value === 'number' ? value + 0.5 : typeof value === 'string' ? `${value}!` : undefined;
        const ignored = path === '' && (key === 'name' || key === 'description');
        expect(hex(encodeLevel(full)) === before, `${path}.${key}`).toBe(ignored);
        node[key] = value;
      }
    };
    visit(full as unknown as Record<string, unknown>, '');
    expect(leaves).toBeGreaterThan(150);
    expect(hex(encodeLevel(full))).toBe(before);
  });

  it('stores each id once, in order of first use, as UTF-8', () => {
    const blob = encodeLevel(level({
      hazards: [{ ...box(), id: 'b' }],
      terminals: [{ ...box(), target: 'ü' }, { ...box(), target: 'b' }],
      doors: [{ ...box(), id: 'ü' }],
    }));
    expect(new DataView(blob.buffer).getUint32(B.H_STRING_COUNT, true)).toBe(2);
    expect(hex(blob).endsWith('01000000' + '02000000' + '62c3bc00')).toBe(true);
    // Ids that differ only in a lone surrogate have the same UTF-8: still one entry, as C++ requires.
    const surrogates = encodeLevel(level({ doors: [{ ...box(), id: '\ud800' }, { ...box(), id: '\ud801' }] }));
    expect(new DataView(surrogates.buffer).getUint32(B.H_STRING_COUNT, true)).toBe(1);
  });
});
