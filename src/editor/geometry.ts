import type { LevelFile, Vec2 } from '../lib/levelSchema';
import { entityBox, patrolEnds, round, type Box, type PatrolEnd } from './document';
import { ENTITY_KINDS, entriesOf, isBoxKind, isPointKind, type Selection } from './kinds';

/** Picking and resizing in world units: pure, so the canvas tools are unit-tested without a canvas. */

/** Round `n` to the grid (a step of 0 leaves it as it is). */
export const snap = (n: number, step: number): number => (step > 0 ? round(Math.round(n / step) * step) : round(n));
export const snapVec = (p: Vec2, step: number): Vec2 => ({ x: snap(p.x, step), y: snap(p.y, step) });

/** Whether `p` is inside `box` grown by `slop` on every side. */
export const boxContains = (box: Box, p: Vec2, slop = 0): boolean =>
  Math.abs(p.x - box.position.x) <= box.size.x / 2 + slop && Math.abs(p.y - box.position.y) <= box.size.y / 2 + slop;

/**
 * The entity under `p`: of everything within `slop` of it, the smallest (so a goal on a big platform, or a door in a
 * wall, can be picked), the spawn and partner before anything else. Null over empty space.
 */
export const hitTest = (draft: LevelFile, p: Vec2, slop: number): Selection | null => {
  let best: { selection: Selection; rank: number } | null = null;
  for (const kind of ENTITY_KINDS) {
    const count = isBoxKind(kind) ? entriesOf(draft, kind).length : 1;
    for (let index = 0; index < count; index++) {
      const selection = { kind, index };
      const box = entityBox(draft, selection);
      if (!box || !boxContains(box, p, slop)) continue;
      // Points win; otherwise the smaller area; ties go to the later entry (drawn on top).
      const rank = isPointKind(kind) ? -1 : box.size.x * box.size.y;
      if (!best || rank <= best.rank) best = { selection, rank };
    }
  }
  return best?.selection ?? null;
};

export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
/** A resize grip, by compass point: `n` is the top edge (+y), `sw` the bottom-left corner. */
export type Handle = (typeof HANDLES)[number];

export const handlePosition = (box: Box, handle: Handle): Vec2 => {
  const hx = box.size.x / 2;
  const hy = box.size.y / 2;
  return {
    x: box.position.x + (handle.includes('e') ? hx : handle.includes('w') ? -hx : 0),
    y: box.position.y + (handle.includes('n') ? hy : handle.includes('s') ? -hy : 0),
  };
};

/** The grip of `box` within `radius` of `p` (corners before edges), or null. */
export const handleAt = (box: Box, p: Vec2, radius: number): Handle | null => {
  let best: { handle: Handle; distance: number } | null = null;
  for (const handle of HANDLES) {
    const h = handlePosition(box, handle);
    const distance = Math.max(Math.abs(p.x - h.x), Math.abs(p.y - h.y));
    if (distance > radius) continue;
    // A corner sits on two edges: it wins a tie.
    const score = distance - (handle.length === 2 ? radius * 0.01 : 0);
    if (!best || score < best.distance) best = { handle, distance: score };
  }
  return best?.handle ?? null;
};

/**
 * `box` with the edges `handle` names moved to `p`, the opposite edges fixed, and never thinner than `minSize`
 * (an edge dragged past its opposite stops there).
 */
export const resizeBox = (box: Box, handle: Handle, p: Vec2, minSize: number): Box => {
  let left = box.position.x - box.size.x / 2;
  let right = box.position.x + box.size.x / 2;
  let bottom = box.position.y - box.size.y / 2;
  let top = box.position.y + box.size.y / 2;
  if (handle.includes('w')) left = Math.min(p.x, right - minSize);
  if (handle.includes('e')) right = Math.max(p.x, left + minSize);
  if (handle.includes('s')) bottom = Math.min(p.y, top - minSize);
  if (handle.includes('n')) top = Math.max(p.y, bottom + minSize);
  return boxFromEdges(left, right, bottom, top);
};

export const boxFromEdges = (left: number, right: number, bottom: number, top: number): Box => ({
  position: { x: round((left + right) / 2), y: round((bottom + top) / 2) },
  size: { x: round(right - left), y: round(top - bottom) },
});

/** The box spanned by two corners (a drag on the canvas), at least `minSize` across. */
export const boxFromCorners = (a: Vec2, b: Vec2, minSize: number): Box => {
  const left = Math.min(a.x, b.x);
  const bottom = Math.min(a.y, b.y);
  return boxFromEdges(left, Math.max(Math.max(a.x, b.x), left + minSize), bottom, Math.max(Math.max(a.y, b.y), bottom + minSize));
};

/** The patrol end of `selection` within `radius` of `p`, or null. */
export const patrolEndAt = (draft: LevelFile, selection: Selection, p: Vec2, radius: number): PatrolEnd | null => {
  const ends = patrolEnds(draft, selection);
  if (!ends) return null;
  const distance = (q: Vec2) => Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y));
  const d0 = distance(ends[0]);
  const d1 = distance(ends[1]);
  if (Math.min(d0, d1) > radius) return null;
  return d1 < d0 ? 1 : 0;
};
