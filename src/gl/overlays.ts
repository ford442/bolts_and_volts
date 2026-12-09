import { gridLineIndices, type AuthoringOverlay } from '../lib/authoring';
import type { Rect } from '../lib/culling';
import { spriteAt, type SpriteBatch, type SpriteInstance } from './spriteBatch';
import type { TextureObject } from './textures';

/**
 * Debug and level-authoring overlays, all solid quads pushed into the frame's sprite batch: rectangle helpers, the
 * cull-rect outline and the authoring grid / platform outlines / snap marker. World space throughout, with line
 * widths in CSS pixels (`px` = world units per CSS pixel) so they keep their on-screen thickness at any size or DPR.
 */

type Vec = { x: number; y: number };
type Box = { position: Vec; size: Vec };

export type OverlayTextures = {
  gridMinor: TextureObject;
  gridMajor: TextureObject;
  gridAxis: TextureObject;
  outline: TextureObject;
  halo: TextureObject;
  snap: TextureObject;
};

/** Pushes solid rectangles into a batch through one reused scratch sprite. */
export class QuadPainter {
  private readonly batch: SpriteBatch<TextureObject>;
  private readonly sprite: SpriteInstance;

  constructor(batch: SpriteBatch<TextureObject>, sprite: SpriteInstance) {
    this.batch = batch;
    this.sprite = sprite;
  }

  /** Solid axis-aligned rectangle centred on `x, y`. */
  fillRect(x: number, y: number, width: number, height: number, texture: TextureObject, alpha = 1): void {
    const s = spriteAt(this.sprite, x, y, width, height, texture);
    s.alpha = alpha;
    this.batch.push(texture, s);
  }

  /** Rectangle outline whose edges are centred on the box boundary, `t` world units thick. */
  strokeRect(position: Vec, size: Vec, t: number, texture: TextureObject): void {
    this.fillRect(position.x, position.y + size.y / 2, size.x + t, t, texture); // top
    this.fillRect(position.x, position.y - size.y / 2, size.x + t, t, texture); // bottom
    this.fillRect(position.x - size.x / 2, position.y, t, size.y + t, texture); // left
    this.fillRect(position.x + size.x / 2, position.y, t, size.y + t, texture); // right
  }
}

/** Debug: outline the rect used for culling. */
export const paintCullRect = (painter: QuadPainter, rect: Rect, px: number, texture: TextureObject): void => {
  const size = { x: rect.maxX - rect.minX, y: rect.maxY - rect.minY };
  const center = { x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 };
  painter.strokeRect(center, size, 3 * px, texture);
};

/**
 * Level-authoring aids, in world space so they line up with platforms whichever background mode is active: grid,
 * high-contrast platform outlines (visible platforms only), and a snap marker.
 */
export const paintAuthoringOverlay = (
  painter: QuadPainter,
  overlay: AuthoringOverlay,
  view: { camera: Vec; worldWidth: number; worldHeight: number; px: number },
  platforms: readonly Box[],
  platformVisible: readonly boolean[],
  textures: OverlayTextures,
): void => {
  const { camera, worldWidth, worldHeight, px } = view;
  const left = camera.x - worldWidth / 2;
  const right = camera.x + worldWidth / 2;
  const bottom = camera.y - worldHeight / 2;
  const top = camera.y + worldHeight / 2;

  if (overlay.grid && overlay.gridStep > 0) {
    const step = overlay.gridStep;
    const majorEvery = step >= 1 ? 5 : Math.max(1, Math.round(1 / step));
    const pick = (index: number) => (index === 0 ? textures.gridAxis : index % majorEvery === 0 ? textures.gridMajor : textures.gridMinor);
    const thickness = (index: number) => (index === 0 ? 3 * px : 1.5 * px);
    for (const i of gridLineIndices(left, right, step)) painter.fillRect(i * step, camera.y, thickness(i), worldHeight, pick(i));
    for (const i of gridLineIndices(bottom, top, step)) painter.fillRect(camera.x, i * step, worldWidth, thickness(i), pick(i));
  }

  if (overlay.strongOutlines) {
    // Dark halo under a bright line keeps the edge visible on both light and dark paintings.
    for (let i = 0; i < platforms.length; i++) {
      if (platformVisible[i]) painter.strokeRect(platforms[i].position, platforms[i].size, 6 * px, textures.halo);
    }
    for (let i = 0; i < platforms.length; i++) {
      if (platformVisible[i]) painter.strokeRect(platforms[i].position, platforms[i].size, 2.5 * px, textures.outline);
    }
  }

  if (overlay.snapMarker) {
    const { x, y } = overlay.snapMarker;
    painter.fillRect(x, y, 14 * px, 3 * px, textures.snap);
    painter.fillRect(x, y, 3 * px, 14 * px, textures.snap);
  }
};
