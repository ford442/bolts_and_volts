import type { GlContext } from './context';

/**
 * Texture creation and ownership. Every texture is stored premultiplied (the sprite and background programs blend
 * with `ONE, ONE_MINUS_SRC_ALPHA`), so linear filtering never mixes the colour of fully transparent texels into an
 * edge. Images are decoded off the main thread (`createImageBitmap`) and allocated immutably (`texStorage2D`).
 */

export type TextureObject = {
  texture: WebGLTexture;
  width: number;
  height: number;
};

export type TextureLoadOptions = {
  /** REPEAT wrapping (tiled platforms, scrolling backgrounds); CLAMP_TO_EDGE otherwise. */
  repeat?: boolean;
  /** NEAREST, no mipmaps (pixel art); trilinear with mipmaps otherwise. Default true. */
  pixelated?: boolean;
};

/** Everything needed to upload a texture again after a context loss, keyed by the `TextureObject` callers hold. */
type TextureSource =
  | { kind: 'image'; bitmap: ImageBitmap; repeat: boolean; pixelated: boolean }
  | { kind: 'solid'; color: Uint8Array };

export type Rgba = readonly [r: number, g: number, b: number, a: number];

/** `color` (straight alpha, 0..255) with its RGB multiplied by its alpha, as the blend function expects. */
export const premultiply = ([r, g, b, a]: Rgba): Uint8Array =>
  new Uint8Array([Math.round((r * a) / 255), Math.round((g * a) / 255), Math.round((b * a) / 255), a]);

/** Mip levels of a full chain for a `width` x `height` texture. */
export const mipLevels = (width: number, height: number): number => Math.floor(Math.log2(Math.max(width, height, 1))) + 1;

/** Fetch and decode an image off the main thread, premultiplied. Rejects on an HTTP error or undecodable data. */
export const decodeImage = async (url: string): Promise<ImageBitmap> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return createImageBitmap(await response.blob(), { premultiplyAlpha: 'premultiply' });
};

export class TextureStore {
  // Every texture made here, with what it was made from, so a restore can upload each one again in place: callers
  // (level assets, the loader's per-URL cache) keep their `TextureObject`s and never notice.
  private sources = new Map<TextureObject, TextureSource>();

  private readonly context: GlContext;

  constructor(context: GlContext) {
    this.context = context;
  }

  /** A 1x1 texture of `color` (straight alpha, 0..255). */
  solid(color: Rgba): TextureObject {
    return this.create({ kind: 'solid', color: premultiply(color) }, 1, 1);
  }

  async load(url: string, options: TextureLoadOptions = {}): Promise<TextureObject> {
    const { repeat = false, pixelated = true } = options;
    const bitmap = await decodeImage(url);
    // A lost context cannot create textures; finish the upload once it is back.
    if (this.context.isLost()) await this.context.untilRestored();
    return this.create({ kind: 'image', bitmap, repeat, pixelated }, bitmap.width, bitmap.height);
  }

  /** After a context restore: upload every texture again into the same `TextureObject`. */
  restoreAll(): void {
    for (const [textureObj, source] of this.sources) textureObj.texture = this.upload(source);
  }

  private create(source: TextureSource, width: number, height: number): TextureObject {
    const textureObj: TextureObject = { texture: this.upload(source), width, height };
    this.sources.set(textureObj, source);
    return textureObj;
  }

  private upload(source: TextureSource): WebGLTexture {
    const gl = this.context.gl;
    const texture = gl.createTexture();
    if (!texture) throw new Error('Failed to create texture');
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (source.kind === 'solid') {
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, source.color);
      setSampling(gl, false, true);
      return texture;
    }
    const { bitmap, repeat, pixelated } = source;
    gl.texStorage2D(gl.TEXTURE_2D, pixelated ? 1 : mipLevels(bitmap.width, bitmap.height), gl.RGBA8, bitmap.width, bitmap.height);
    // The UNPACK_* pixel-store flags do not apply to an ImageBitmap: it was premultiplied when decoded.
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    setSampling(gl, repeat, pixelated);
    if (!pixelated) gl.generateMipmap(gl.TEXTURE_2D);
    return texture;
  }
}

function setSampling(gl: WebGL2RenderingContext, repeat: boolean, pixelated: boolean): void {
  const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, pixelated ? gl.NEAREST : gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, pixelated ? gl.NEAREST : gl.LINEAR);
}
