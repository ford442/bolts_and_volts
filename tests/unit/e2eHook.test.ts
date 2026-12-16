import { describe, expect, it } from 'vitest';
import type { InputSource } from '../../src/game/actions';
import { E2eControl, e2eRequested } from '../../src/game/e2eHook';
import { encodeReplay, INPUT_BIT } from '../../src/game/replay';

const device = (bits: number): InputSource => ({ poll: () => bits, discard: () => undefined });
const code = encodeReplay({ simVersion: 1, levelId: 'x', levelHash: '0'.repeat(16), checkpoint: null, runs: [{ bits: INPUT_BIT.right, length: 3 }, { bits: 0, length: 1 }] });

describe('e2e hook', () => {
  it('is asked for by ?e2e only', () => {
    expect(e2eRequested('?e2e')).toBe(true);
    expect(e2eRequested('?edit')).toBe(false);
    expect(e2eRequested('')).toBe(false);
  });

  it('starts frozen and passes the real devices through until a replay is fed', () => {
    const control = new E2eControl();
    const input = control.wrap(device(INPUT_BIT.jump));
    expect(control.frozen).toBe(true);
    expect(input.poll()).toBe(INPUT_BIT.jump);
    expect(control.tickCount).toBe(1);
  });

  it('feeds the recorded keys, then reports a run that ends before the level completes', async () => {
    const control = new E2eControl();
    const input = control.wrap(device(INPUT_BIT.jump));
    const outcome = control.start(code);
    expect(control.frozen).toBe(false);
    expect([input.poll(), input.poll(), input.poll(), input.poll()]).toEqual([INPUT_BIT.right, INPUT_BIT.right, INPUT_BIT.right, 0]);
    expect(input.poll()).toBe(0);
    expect(await outcome).toMatchObject({ completed: false, ticks: 4 });
    expect(control.frozen).toBe(true);
  });

  it('resolves with the mission counts when the level completes, and freezes', async () => {
    const control = new E2eControl();
    const input = control.wrap(device(0));
    const outcome = control.start(code);
    input.poll();
    control.onComplete({ ticks: 2, respawns: 0, collected: 1, collectibles: 3 });
    expect(await outcome).toEqual({ completed: true, ticks: 1, results: { ticks: 2, respawns: 0, collected: 1, collectibles: 3 } });
    expect(control.frozen).toBe(true);
  });

  it('refuses a code that does not decode', async () => {
    expect(await new E2eControl().start('nonsense')).toMatchObject({ completed: false });
  });
});
