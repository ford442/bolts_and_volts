import type { Vec2 } from '../lib/levelSchema';
import { VIEW_WORLD_WIDTH } from '../lib/authoring';

/**
 * The editor's free camera: a centre and how many world units fit across the canvas (the game always shows
 * `VIEW_WORLD_WIDTH`; the editor can zoom out to see a whole level). The height follows the canvas aspect, as in play.
 */
export type EditorView = { center: Vec2; width: number };

export const MIN_VIEW_WIDTH = 2;
export const MAX_VIEW_WIDTH = 400;

export const clampWidth = (width: number): number => Math.min(MAX_VIEW_WIDTH, Math.max(MIN_VIEW_WIDTH, width));

export const defaultView = (center: Vec2 = { x: 0, y: 0 }): EditorView => ({ center, width: VIEW_WORLD_WIDTH * 2 });

/** Canvas width over height. */
export const viewHeight = (view: EditorView, aspect: number): number => view.width / aspect;

/** A point given as a fraction of the canvas (u right, v down, 0..1) in world units (+y up). */
export const toWorld = (view: EditorView, u: number, v: number, aspect: number): Vec2 => ({
  x: view.center.x + (u - 0.5) * view.width,
  y: view.center.y + (0.5 - v) * viewHeight(view, aspect),
});

/** Zoom by `factor` (> 1 zooms out) keeping the world point `anchor` where it is on screen. */
export const zoomAround = (view: EditorView, anchor: Vec2, factor: number): EditorView => {
  const width = clampWidth(view.width * factor);
  const k = width / view.width;
  return {
    width,
    center: { x: anchor.x + (view.center.x - anchor.x) * k, y: anchor.y + (view.center.y - anchor.y) * k },
  };
};

/** A view showing the whole rectangle with a margin (a fraction of its size), at least the minimum width. */
export const frameRect = (rect: { min: Vec2; max: Vec2 }, aspect: number, margin = 0.1): EditorView => {
  const w = Math.max(rect.max.x - rect.min.x, 1);
  const h = Math.max(rect.max.y - rect.min.y, 1);
  return {
    center: { x: (rect.min.x + rect.max.x) / 2, y: (rect.min.y + rect.max.y) / 2 },
    width: clampWidth(Math.max(w, h * aspect) * (1 + 2 * margin)),
  };
};

/** A part of the canvas in CSS pixels from its top-left corner. */
export type PixelArea = { left: number; top: number; right: number; bottom: number };

/**
 * `frameRect`, but fitting the rectangle into `area` of a `width` x `height` pixel canvas (the part the editor's panels
 * leave uncovered). An area under a third of the canvas either way is ignored: a narrow window frames the whole canvas.
 */
export const frameRectIn = (rect: { min: Vec2; max: Vec2 }, width: number, height: number, area: PixelArea, margin = 0.1): EditorView => {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const areaW = area.right - area.left;
  const areaH = area.bottom - area.top;
  if (areaW < w / 3 || areaH < h / 3) return frameRect(rect, w / h, margin);
  const framed = frameRect(rect, areaW / areaH, margin);
  const view = { center: framed.center, width: clampWidth(framed.width * (w / areaW)) };
  const px = view.width / w;
  return {
    width: view.width,
    center: {
      x: framed.center.x - ((area.left + area.right) / 2 - w / 2) * px,
      y: framed.center.y + ((area.top + area.bottom) / 2 - h / 2) * px,
    },
  };
};

/** World units per CSS pixel of a canvas `cssWidth` pixels wide: overlay lines and grips keep their on-screen size. */
export const worldPerPixel = (view: EditorView, cssWidth: number): number => view.width / Math.max(1, cssWidth);

/**
 * The grid spacing to draw: the snap step, doubled while lines would be closer than `minPixels` apart (a zoomed-out
 * view would otherwise be a solid wash of lines). Snapping still uses the step itself.
 */
export const visibleGridStep = (step: number, pixelSize: number, minPixels = 16): number => {
  let shown = step;
  while (shown / pixelSize < minPixels) shown *= 2;
  return shown;
};
