import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PLATFORMS, legacyHazardId, normalizeLevelData } from '../../src/lib/levelData';

const base = {
  spawn: { x: 0, y: -1 },
  platforms: [{ position: { x: 0, y: -3 }, size: { x: 10, y: 0.4 } }],
  goals: [{ position: { x: 5, y: -2 }, size: { x: 1, y: 1 } }],
};

describe('normalizeLevelData — checkpoints', () => {
  it('passes valid checkpoints through (position and size only) and drops bad ones', () => {
    const { coreLevel } = normalizeLevelData({
      ...base,
      checkpoints: [
        { position: { x: 4, y: 0 }, size: { x: 1, y: 2 }, label: 'flag' },
        { position: { x: 'a', y: 0 }, size: { x: 1, y: 1 } },
        { size: { x: 1, y: 1 } },
        7,
      ],
    });
    expect(coreLevel.checkpoints).toEqual([{ position: { x: 4, y: 0 }, size: { x: 1, y: 2 } }]);
  });

  it('leaves the key off when there are none', () => {
    expect(normalizeLevelData(base).coreLevel).not.toHaveProperty('checkpoints');
    expect(normalizeLevelData({ ...base, checkpoints: 'x' }).coreLevel).not.toHaveProperty('checkpoints');
  });
});

describe('normalizeLevelData — killY', () => {
  it('passes a finite killY through and leaves the key off otherwise (C++ derives the default)', () => {
    expect(normalizeLevelData({ ...base, killY: -12.5 }).coreLevel.killY).toBe(-12.5);
    expect(normalizeLevelData({ ...base, killY: 0 }).coreLevel.killY).toBe(0);
    for (const bad of ['-12', null, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(normalizeLevelData({ ...base, killY: bad }).coreLevel).not.toHaveProperty('killY');
    }
    expect(normalizeLevelData(base).coreLevel).not.toHaveProperty('killY');
  });
});

describe('normalizeLevelData — courier entities', () => {
  it('passes hazards, payload and terminals through to the core level', () => {
    const { coreLevel } = normalizeLevelData({
      ...base,
      hazards: [
        { position: { x: 8, y: -1 }, size: { x: 0.8, y: 0.6 }, patrol: { x0: 6, x1: 10, speed: 1.5 }, label: 'cat' },
        { position: { x: 3, y: -1 }, size: { x: 0.4, y: 2 } },
      ],
      payload: { position: { x: 2, y: -0.2 }, size: { x: 0.4, y: 0.4 }, label: 'box' },
      terminals: [{ position: { x: 12, y: 1 }, size: { x: 0.6, y: 0.8 }, target: 'gate' }],
    });
    expect(coreLevel.hazards).toEqual([
      { position: { x: 8, y: -1 }, size: { x: 0.8, y: 0.6 }, patrol: { x0: 6, x1: 10, speed: 1.5 } },
      { position: { x: 3, y: -1 }, size: { x: 0.4, y: 2 } },
    ]);
    expect(coreLevel.payload).toEqual({ position: { x: 2, y: -0.2 }, size: { x: 0.4, y: 0.4 } });
    expect(coreLevel.terminals).toEqual([{ position: { x: 12, y: 1 }, size: { x: 0.6, y: 0.8 }, target: 'gate' }]);
  });

  it('turns a legacy disablesHazard index into a target id, naming the hazard when it has no id', () => {
    const { coreLevel } = normalizeLevelData({
      ...base,
      hazards: [
        { position: { x: 1, y: 'a' }, size: { x: 1, y: 1 } }, // dropped: the indices count kept hazards
        { position: { x: 3, y: -1 }, size: { x: 0.4, y: 2 } },
        { id: 'laser', position: { x: 5, y: -1 }, size: { x: 0.4, y: 2 } },
      ],
      terminals: [
        { position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, disablesHazard: 0 },
        { position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, disablesHazard: 1 },
        { position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, disablesHazard: 5 },
        { position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, disablesHazard: 0, target: 'laser' },
      ],
    });
    expect(coreLevel.hazards?.map((hazard) => hazard.id)).toEqual([legacyHazardId(0), 'laser']);
    expect(coreLevel.terminals?.map((terminal) => terminal.target)).toEqual([legacyHazardId(0), 'laser', undefined, 'laser']);
  });

  it('drops what C++ could not use, leniently', () => {
    const { coreLevel } = normalizeLevelData({
      ...base,
      hazards: [
        { position: { x: 1, y: 'a' }, size: { x: 1, y: 1 } },
        { position: { x: 2, y: 0 }, size: { x: 1, y: 1 }, patrol: { x0: 0, speed: 1 } },
        7,
      ],
      payload: { position: { x: 0, y: 0 } },
      terminals: [
        { position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, disablesHazard: -1 },
        { position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, target: 7 },
        { position: { x: 0, y: 0 } },
        { position: { x: 4, y: 0 }, size: { x: 1, y: 1 }, disablesHazard: 0 },
      ],
    });
    // The bad entry is gone, so the static hazard is index 0, which is what the last terminal targets. A terminal
    // with a bad target is kept and targets nothing; one without a size is dropped.
    expect(coreLevel.hazards).toEqual([{ id: legacyHazardId(0), position: { x: 2, y: 0 }, size: { x: 1, y: 1 } }]);
    expect(coreLevel.payload).toBeUndefined();
    expect(coreLevel.terminals).toEqual([
      { position: { x: 0, y: 0 }, size: { x: 1, y: 1 } },
      { position: { x: 0, y: 0 }, size: { x: 1, y: 1 } },
      { position: { x: 4, y: 0 }, size: { x: 1, y: 1 }, target: legacyHazardId(0) },
    ]);
  });

  it('leaves the existing levels without any of the new keys', () => {
    for (const name of ['test-1', 'demo-decor', 'demo-pano']) {
      const { coreLevel } = normalizeLevelData(JSON.parse(readFileSync(`public/levels/${name}.json`, 'utf8')));
      expect(coreLevel).not.toHaveProperty('hazards');
      expect(coreLevel).not.toHaveProperty('payload');
      expect(coreLevel).not.toHaveProperty('terminals');
    }
  });

  it('loads the courier demo level with all three', () => {
    const { coreLevel } = normalizeLevelData(JSON.parse(readFileSync('public/levels/courier-1.json', 'utf8')));
    expect(coreLevel.hazards).toHaveLength(3);
    expect(coreLevel.payload).toBeDefined();
    expect(coreLevel.terminals).toEqual([expect.objectContaining({ target: 'laser-gate' })]);
    expect(coreLevel.hazards?.[1]).toMatchObject({ id: 'laser-gate' });
    expect(coreLevel.hazards?.[1].patrol).toBeUndefined(); // the gate the terminal opens is the static one
  });
});

describe('normalizeLevelData — one-way and moving platforms, launchers', () => {
  it('passes oneWay and complete patrols through, and keeps platform indices', () => {
    const { coreLevel, platformVisualFlags } = normalizeLevelData({
      ...base,
      platforms: [
        { position: { x: 0, y: -3 }, size: { x: 10, y: 0.4 }, oneWay: false },
        { position: { x: 2, y: -1 }, size: { x: 2, y: 0.2 }, oneWay: true, visual: false },
        { position: { x: 4, y: -2 }, size: { x: 2, y: 0.2 }, patrol: { x0: 4, y0: -2, x1: 8, y1: 0, speed: 1.5 } },
        { position: { x: 5, y: -2 }, size: { x: 2, y: 0.2 }, patrol: { x0: 5, y0: -2, x1: 8, y1: 0 } },
        { position: { x: 6, y: -2 }, size: { x: 2, y: 0.2 }, oneWay: 'yes' },
      ],
    });
    expect(coreLevel.platforms).toEqual([
      { position: { x: 0, y: -3 }, size: { x: 10, y: 0.4 } },
      { position: { x: 2, y: -1 }, size: { x: 2, y: 0.2 }, oneWay: true },
      { position: { x: 4, y: -2 }, size: { x: 2, y: 0.2 }, patrol: { x0: 4, y0: -2, x1: 8, y1: 0, speed: 1.5 } },
      { position: { x: 5, y: -2 }, size: { x: 2, y: 0.2 } }, // no speed: static
      { position: { x: 6, y: -2 }, size: { x: 2, y: 0.2 } },
    ]);
    expect(platformVisualFlags).toEqual([true, false, true, true, true]);
  });

  it('passes launchers with a velocity and drops the rest', () => {
    const { coreLevel } = normalizeLevelData({
      ...base,
      launchers: [
        { position: { x: 1, y: 0 }, size: { x: 1, y: 0.4 }, velocity: { x: 0.5, y: 9 }, label: 'pad' },
        { position: { x: 2, y: 0 }, size: { x: 1, y: 0.4 } },
        { position: { x: 3, y: 0 }, size: { x: 1, y: 0.4 }, velocity: { x: 'a', y: 1 } },
      ],
    });
    expect(coreLevel.launchers).toEqual([{ position: { x: 1, y: 0 }, size: { x: 1, y: 0.4 }, velocity: { x: 0.5, y: 9 } }]);
    expect(normalizeLevelData(base).coreLevel).not.toHaveProperty('launchers');
  });

  it('loads courier-2 with a one-way hatch, a tram and a launch pad', () => {
    const { coreLevel } = normalizeLevelData(JSON.parse(readFileSync('public/levels/courier-2.json', 'utf8')));
    expect(coreLevel.platforms.filter((p) => p.oneWay)).toHaveLength(2);
    expect(coreLevel.platforms.filter((p) => p.patrol)).toHaveLength(1);
    expect(coreLevel.launchers).toHaveLength(1);
    expect(coreLevel).not.toHaveProperty('payload');
  });
});

describe('DEFAULT_PLATFORMS', () => {
  it("matches Game.cpp's defaultLevel(), which a new Game collides with until the first loadLevel", () => {
    // The snapshot no longer carries platforms, so before any level loads the renderer draws this list.
    const source = readFileSync('cpp/src/Game.cpp', 'utf8');
    const body = source.slice(source.indexOf('LevelSpec defaultLevel()'));
    const start = body.indexOf('level.platforms = {');
    const block = body.slice(start, body.indexOf('\n    };', start));
    const num = String.raw`(-?\d+(?:\.\d+)?)f`;
    const entry = new RegExp(String.raw`\{\s*\{${num},\s*${num}\},\s*\{${num},\s*${num}\}\s*\}`, 'g');
    const parsed = [...block.matchAll(entry)].map((m) => ({
      position: { x: Number(m[1]), y: Number(m[2]) },
      size: { x: Number(m[3]), y: Number(m[4]) },
    }));
    expect(parsed).toEqual(DEFAULT_PLATFORMS);
  });

  it('is what a level without valid platforms falls back to', () => {
    expect(normalizeLevelData({ platforms: [] }).coreLevel.platforms).toEqual(DEFAULT_PLATFORMS);
  });
});
