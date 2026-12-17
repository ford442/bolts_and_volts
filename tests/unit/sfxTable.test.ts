import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { loadSfxTable, parseSfxTable } from '../../src/audio/sfxTable';

const root = new URL('../../', import.meta.url);
const tableJson: unknown = JSON.parse(readFileSync(new URL('public/audio/sfx.json', root), 'utf8'));

describe('parseSfxTable', () => {
  it('resolves files under the base and fills in the defaults', () => {
    const { sounds, problems } = parseSfxTable(
      { version: 1, sounds: { a: { file: 'a.mp3' }, b: { file: 'sub/b.mp3', gain: 0.5, pitchJitter: 0.1, voices: 2 } } },
      '/bolts/audio/',
    );
    expect(problems).toEqual([]);
    expect(sounds.a).toEqual({ url: '/bolts/audio/a.mp3', gain: 1, pitchJitter: 0 });
    expect(sounds.b).toEqual({ url: '/bolts/audio/sub/b.mp3', gain: 0.5, pitchJitter: 0.1, voices: 2 });
  });

  it('drops a bad entry, names it, and keeps the others', () => {
    const { sounds, problems } = parseSfxTable(
      {
        version: 1,
        sounds: {
          ok: { file: 'ok.mp3' },
          escape: { file: '../secret.mp3' },
          absolute: { file: '/x.mp3' },
          remote: { file: 'https://example.com/x.mp3' },
          loud: { file: 'loud.mp3', gain: 9 },
          fractional: { file: 'f.mp3', voices: 1.5 },
          zero: { file: 'z.mp3', voices: 0 },
          unknown: { file: 'u.mp3', pan: 1 },
          notAnObject: 'x.mp3',
        },
      },
      './audio/',
    );
    expect(Object.keys(sounds)).toEqual(['ok']);
    expect(problems.map((p) => p.name)).toEqual(['escape', 'absolute', 'remote', 'loud', 'fractional', 'zero', 'unknown', 'notAnObject']);
  });

  it('throws for something that is not a table', () => {
    expect(() => parseSfxTable({ sounds: {} }, './audio/')).toThrow();
    expect(() => parseSfxTable({ version: 2, sounds: {} }, './audio/')).toThrow();
    expect(() => parseSfxTable(null, './audio/')).toThrow();
  });
});

describe('loadSfxTable', () => {
  const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => body }) as Response;

  it('fetches and parses, reporting dropped entries as failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchFn = vi.fn().mockResolvedValue(reply({ version: 1, sounds: { a: { file: 'a.mp3' }, b: { file: '../b.mp3' } } }));
    const { table, failed } = await loadSfxTable('./audio/sfx.json', './audio/', fetchFn);
    expect(Object.keys(table.sounds)).toEqual(['a']);
    expect(failed).toEqual(['b']);
  });

  it('never rejects: an unreadable table leaves every sound silent and says so', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const fetchFn of [
      vi.fn().mockResolvedValue(reply({}, false)),
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
      vi.fn().mockResolvedValue(reply({ nope: true })),
    ]) {
      expect(await loadSfxTable('./audio/sfx.json', './audio/', fetchFn)).toEqual({
        table: { sounds: {}, problems: [] },
        failed: ['sound table'],
      });
    }
  });
});

describe('public/audio/sfx.json', () => {
  const { sounds, problems } = parseSfxTable(tableJson, './audio/');

  it('is valid, and every file it names exists', () => {
    expect(problems).toEqual([]);
    const present = new Set(readdirSync(new URL('public/audio/', root)));
    for (const [name, sound] of Object.entries(sounds)) expect(present.has(sound.url.replace('./audio/', '')), name).toBe(true);
  });

  it('has no audio file that nothing plays', () => {
    const used = new Set(Object.values(sounds).map((s) => s.url.replace('./audio/', '')));
    const unused = readdirSync(new URL('public/audio/', root)).filter((f) => f.endsWith('.mp3') && !used.has(f));
    expect(unused).toEqual([]);
  });

  it('keeps each effect short (the asset budget wants small files)', () => {
    for (const sound of Object.values(sounds)) {
      expect(statSync(new URL(`public/audio/${sound.url.replace('./audio/', '')}`, root)).size).toBeLessThan(32 * 1024);
    }
  });

  // The sound names are a string seam between Game.cpp and this table; a typo on either side would be silent in play.
  it('has exactly the sounds Game.cpp plays', () => {
    const cpp = readFileSync(new URL('cpp/src/Game.cpp', root), 'utf8');
    const played = [...cpp.matchAll(/playSound\("([a-z_]+)"\)/g)].map((m) => m[1]);
    expect([...new Set(played)].sort()).toEqual(Object.keys(sounds).sort());
  });
});
