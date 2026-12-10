import { describe, expect, it } from 'vitest';
import { readEditRequest, readShareCode } from '../../src/lib/editMode';
import { toBase64Url } from '../../src/game/replay';
import {
  checkSharedLevel,
  decodeLevelShare,
  encodeLevelShare,
  isBundledImagePath,
  SHARE_LIMITS,
  SHARE_PREFIX,
  shareUrl,
} from '../../src/lib/levelShare';
import { readLevelFile } from './wasmHarness';

const deflate = async (text: string): Promise<string> => {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return SHARE_PREFIX + toBase64Url(new Uint8Array(await new Response(stream).arrayBuffer()));
};

const tiny = {
  spawn: { x: 0, y: 0.5 },
  platforms: [{ position: { x: 0, y: -0.2 }, size: { x: 10, y: 0.4 } }],
  goals: [{ position: { x: 4, y: 0.6 }, size: { x: 1, y: 1 } }],
};

describe('level share codes', () => {
  it('round-trips every shipped level through a link', async () => {
    for (const file of ['test-1.json', 'courier-1.json', 'courier-2.json', 'courier-3.json', 'courier-4.json', 'demo-decor.json']) {
      const level = readLevelFile(file);
      const code = await encodeLevelShare(level);
      expect(code.startsWith(SHARE_PREFIX)).toBe(true);
      expect(code).toMatch(/^bvl1\.[A-Za-z0-9_-]+$/);
      const decoded = await decodeLevelShare(code);
      expect(decoded.ok, file).toBe(true);
      if (decoded.ok) expect(decoded.warnings).toEqual([]);
    }
  });

  it('builds a link on the page, dropping its query unless editing', () => {
    expect(shareUrl('https://example.test/bolts/?edit=courier-1#x', 'bvl1.abc')).toBe('https://example.test/bolts/#level=bvl1.abc');
    expect(shareUrl('https://example.test/bolts/', 'bvl1.abc', true)).toBe('https://example.test/bolts/?edit#level=bvl1.abc');
  });

  it('rejects codes that are not links, damaged or too large', async () => {
    expect(await decodeLevelShare('hello')).toMatchObject({ ok: false });
    expect(await decodeLevelShare(`${SHARE_PREFIX}!!!`)).toMatchObject({ ok: false });
    expect(await decodeLevelShare(`${SHARE_PREFIX}${toBase64Url(new Uint8Array([1, 2, 3, 4]))}`)).toMatchObject({ ok: false });
    expect(await decodeLevelShare(SHARE_PREFIX + 'A'.repeat(SHARE_LIMITS.codeLength))).toMatchObject({ ok: false, error: 'This level link is too long.' });
    expect(await decodeLevelShare(await deflate('{ not json'))).toMatchObject({ ok: false });
    // A small code that inflates past the JSON limit (a zip bomb) stops inflating at the limit.
    const bomb = await deflate(`{"name":"${' '.repeat(SHARE_LIMITS.jsonBytes + 10)}"}`);
    expect(bomb.length).toBeLessThan(2000);
    const result = await decodeLevelShare(bomb);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('bytes of level');
  });

  it('refuses to encode a level over the limits', async () => {
    const huge = { ...tiny, description: 'x'.repeat(SHARE_LIMITS.jsonBytes) };
    await expect(encodeLevelShare(huge)).rejects.toThrow(/too large/);
  });

  it('caps entry counts, magnitudes, strings and depth', () => {
    const many = { ...tiny, platforms: Array.from({ length: SHARE_LIMITS.entriesPerList + 1 }, () => tiny.platforms[0]) };
    expect(checkSharedLevel(many)).toMatchObject({ ok: false });
    const total = {
      ...tiny,
      platforms: Array.from({ length: 1900 }, () => tiny.platforms[0]),
      hazards: Array.from({ length: 1900 }, () => tiny.goals[0]),
      collectibles: Array.from({ length: 1900 }, () => tiny.goals[0]),
    };
    const totalResult = checkSharedLevel(total);
    expect(totalResult.ok).toBe(false);
    if (!totalResult.ok) expect(totalResult.error).toContain('entries in all');
    expect(checkSharedLevel({ ...tiny, spawn: { x: 1e9, y: 0 } })).toMatchObject({ ok: false });
    expect(checkSharedLevel({ ...tiny, name: 'n'.repeat(SHARE_LIMITS.text + 1) })).toMatchObject({ ok: false });
    let deep: unknown = 1;
    for (let i = 0; i < 12; i++) deep = { deep };
    expect(checkSharedLevel({ ...tiny, extra: deep })).toMatchObject({ ok: false });
    expect(checkSharedLevel([tiny])).toMatchObject({ ok: false });
  });

  it('rejects a level with schema errors but keeps one with warnings', () => {
    expect(checkSharedLevel({ ...tiny, platforms: [{ position: { x: 0 }, size: { x: 1, y: 1 } }] })).toMatchObject({ ok: false });
    const warned = checkSharedLevel({ ...tiny, goals: [] });
    expect(warned.ok).toBe(true);
  });

  it('only keeps images the game ships', () => {
    expect(isBundledImagePath('./background.webp')).toBe(true);
    expect(isBundledImagePath('art/layer-1.png')).toBe(true);
    for (const bad of ['https://evil.test/a.png', '//evil.test/a.png', '/abs.png', '../up.png', 'a/../../b.png', 'data:image/png;base64,AAAA', 'javascript:alert(1)//.png', 'x.svg', 'x.png?y', 42]) {
      expect(isBundledImagePath(bad), String(bad)).toBe(false);
    }
    const result = checkSharedLevel({
      ...tiny,
      backgroundLayers: [{ image: 'https://evil.test/bg.png', parallax: 0.5 }, { image: './background.webp', parallax: 0.2 }],
      decor: [{ image: 'https://evil.test/d.png', position: { x: 0, y: 0 }, size: { x: 1, y: 1 } }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.level.backgroundLayers?.map((layer) => layer.image)).toEqual(['./background.webp']);
    expect(result.level.decor).toBeUndefined();
    expect(result.warnings).toHaveLength(2);
  });
});

describe('edit mode and share fragments in the URL', () => {
  it('reads ?edit and its level id', () => {
    expect(readEditRequest('')).toEqual({ edit: false });
    expect(readEditRequest('?foo=1')).toEqual({ edit: false });
    expect(readEditRequest('?edit')).toEqual({ edit: true, levelId: null });
    expect(readEditRequest('?edit=courier-2')).toEqual({ edit: true, levelId: 'courier-2' });
    expect(readEditRequest('?edit=%20')).toEqual({ edit: true, levelId: null });
  });

  it('reads #level=<code>', () => {
    expect(readShareCode('')).toBeNull();
    expect(readShareCode('#level=')).toBeNull();
    expect(readShareCode('#level=bvl1.abc')).toBe('bvl1.abc');
    expect(readShareCode('level=bvl1.abc&x=1')).toBe('bvl1.abc');
  });
});
