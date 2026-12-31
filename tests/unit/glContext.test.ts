import { describe, expect, it, vi } from 'vitest';
import { createWebGL2Context, formatGpuInfo, powerPreferenceFor } from '../../src/gl/context';

describe('powerPreference', () => {
  it('is the default unless ?gpu=high asks for the discrete GPU', () => {
    expect(powerPreferenceFor('')).toBe('default');
    expect(powerPreferenceFor('?gpu=low')).toBe('default');
    expect(powerPreferenceFor('?e2e&gpu=high')).toBe('high-performance');
  });

  it('is passed to getContext, on the retry too', () => {
    const getContext = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce({});
    createWebGL2Context({ getContext } as unknown as HTMLCanvasElement, 'high-performance');
    expect(getContext.mock.calls.map(([, attributes]) => attributes.powerPreference)).toEqual(['high-performance', 'high-performance']);
  });
});

describe('formatGpuInfo', () => {
  it('lists the renderer, the texture limit and the granted attributes', () => {
    const text = formatGpuInfo({ renderer: 'SwiftShader', maxTextureSize: 8192, attributes: { alpha: false, depth: false } });
    expect(text).toBe('gpu    SwiftShader\nmaxtex 8192\ngl     alpha=false depth=false');
  });

  it('says when the browser reports no attributes', () => {
    expect(formatGpuInfo({ renderer: 'x', maxTextureSize: 1, attributes: null })).toContain('unknown');
  });
});
