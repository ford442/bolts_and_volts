import { describe, expect, it } from 'vitest';
import { assetUrl } from '../../src/lib/assetUrl';

describe('assetUrl', () => {
  it('keeps the relative base of the shipped build (`base: "./"`)', () => {
    expect(assetUrl('levels/manifest.json', './')).toBe('./levels/manifest.json');
  });

  it('puts a subfolder deployment under its base', () => {
    expect(assetUrl('levels/test-1.json', '/games/bolts/')).toBe('/games/bolts/levels/test-1.json');
    expect(assetUrl('levels/test-1.json', '/')).toBe('/levels/test-1.json');
  });

  it('accepts a path with a leading ./ or /, and a base without its trailing slash', () => {
    expect(assetUrl('./levels/a.json', '/sub/')).toBe('/sub/levels/a.json');
    expect(assetUrl('/levels/a.json', '/sub/')).toBe('/sub/levels/a.json');
    expect(assetUrl('levels/a.json', '/sub')).toBe('/sub/levels/a.json');
    expect(assetUrl('levels/a.json', '.')).toBe('./levels/a.json');
  });

  it('leaves the rest of the path alone', () => {
    expect(assetUrl('levels/my level.json', './')).toBe('./levels/my level.json');
    expect(assetUrl('levels/../x.json', './')).toBe('./levels/../x.json');
  });
});
