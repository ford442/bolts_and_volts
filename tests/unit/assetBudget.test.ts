import { describe, expect, it } from 'vitest';
import { BUDGET, checkBudget, listFiles } from '../../scripts/check-asset-budget.mjs';

const KiB = 1024;
const MiB = 1024 * KiB;
const file = (path: string, bytes: number) => ({ path, bytes });

/** The listed exceptions, present and at their size, so a case only has to add what it is testing. */
const baseline = () => Object.entries(BUDGET.maxBytesByPath).map(([path, max]) => file(path, Math.floor(max * 0.9)));

describe('asset budget', () => {
  it('passes what ships from public/ today', () => {
    expect(checkBudget(listFiles('public'))).toEqual([]);
  });

  it('flags the oversized files from the audit: 47 s of silence in jump.mp3, a lossless 8.8 MB background', () => {
    const problems = checkBudget([...baseline().filter((f) => f.path !== 'background.webp'), file('jump.mp3', 744 * KiB), file('background.png', 8.8 * MiB)]);
    expect(problems.some((p) => p.startsWith('jump.mp3:'))).toBe(true);
    expect(problems.some((p) => p.startsWith('background.png:'))).toBe(true);
  });

  it('holds new files to the default per-file budget', () => {
    expect(checkBudget([...baseline(), file('new.png', BUDGET.defaultMaxBytes)])).toEqual([]);
    expect(checkBudget([...baseline(), file('new.png', BUDGET.defaultMaxBytes + 1)])).toHaveLength(1);
  });

  it('applies a listed exception to its own path only', () => {
    const [path, max] = Object.entries(BUDGET.maxBytesByPath)[0];
    expect(checkBudget([...baseline().filter((f) => f.path !== path), file(path, max)])).toEqual([]);
    expect(checkBudget([...baseline().filter((f) => f.path !== path), file(path, max + 1)])).toHaveLength(1);
    expect(checkBudget([...baseline(), file(`other/${path}`, max)])).toHaveLength(1);
  });

  it('rejects working copies, source formats and editor litter', () => {
    for (const path of ['platform_orig.png', 'wazzy_spritesheet_orig.png', 'sprites/hero.original.png', 'art.psd', 'mix.wav', '.DS_Store', 'levels/.DS_Store']) {
      expect(checkBudget([...baseline(), file(path, 1)]), path).toHaveLength(1);
    }
    for (const path of ['original-sound.mp3', 'priority.png', 'platform.png', 'levels/demo-pano/pano.png']) {
      expect(checkBudget([...baseline(), file(path, 1)]).filter((p) => p.startsWith(`${path}:`)), path).toEqual([]);
    }
  });

  it('flags a total over budget even when every file fits', () => {
    const many = Array.from({ length: 40 }, (_, i) => file(`filler-${i}.png`, BUDGET.defaultMaxBytes));
    const problems = checkBudget(many);
    expect(problems.some((p) => p.startsWith('total '))).toBe(true);
  });

  it('flags an exception whose file is gone, so the list cannot go stale', () => {
    const [path] = Object.keys(BUDGET.maxBytesByPath);
    const problems = checkBudget(baseline().filter((f) => f.path !== path));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${path}: listed in maxBytesByPath but not found`);
  });
});
