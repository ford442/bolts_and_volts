import type { OverlayQuad } from '../gl/scene';
import type { LevelFile, Vec2 } from '../lib/levelSchema';
import { entityBox, entryOf, patrolEnds, targetLinks, type Box } from './document';
import { HANDLES, handlePosition } from './geometry';
import { isBoxKind, KIND_INFO, type EntityKind, type Rgba, type Selection } from './kinds';

/**
 * What the editor draws over the level, as solid quads in world units (`Scene.quads`): the triggers the game does not
 * draw (checkpoints, dialogue boxes), patrol paths, target links, the bounds and the kill plane, then the hovered and
 * selected entity with its grips, the launcher arc and the box being placed. Line widths are given in CSS pixels and
 * turned into world units with `px`, so they keep their size at any zoom. Pure: tests check the quads.
 */

export const OVERLAY_COLORS = {
  bounds: 0xffffff40,
  killPlane: 0xff4040a0,
  checkpointFill: 0x50ff8c30,
  checkpointLine: 0x50ff8cb0,
  dialogueFill: 0xffffff1c,
  dialogueLine: 0xffffff90,
  patrol: 0x7fdcff90,
  patrolEnd: 0x7fdcffd0,
  link: 0xffd24d90,
  linkSelected: 0xffd24dff,
  hover: 0xffffffb0,
  halo: 0x000000c0,
  selected: 0xffeb00ff,
  handle: 0xffffffff,
  patrolHandle: 0x00aaffff,
  arc: 0xff9d00ff,
} as const;

export const rgbaToColor = ([r, g, b, a]: Rgba, alpha = a): number =>
  (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8) | (alpha & 255)) >>> 0;

export type OverlayInput = {
  draft: LevelFile;
  /** World units per CSS pixel. */
  px: number;
  /** The visible rectangle (the kill plane is drawn across it). */
  view: { min: Vec2; max: Vec2 };
  selection: Selection | null;
  hover: Selection | null;
  /** The selected launcher's path from the headless simulation. */
  arc: readonly Vec2[] | null;
  /** The box a placement drag would create, and its kind. */
  placement: { kind: EntityKind; box: Box } | null;
};

class Quads {
  readonly out: OverlayQuad[] = [];

  rect(x: number, y: number, w: number, h: number, color: number): void {
    this.out.push({ x, y, w, h, color });
  }

  fill(box: Box, color: number): void {
    this.rect(box.position.x, box.position.y, box.size.x, box.size.y, color);
  }

  /** Outline centred on the box edges, `t` world units thick. */
  stroke(box: Box, t: number, color: number): void {
    const { position: p, size: s } = box;
    this.rect(p.x, p.y + s.y / 2, s.x + t, t, color);
    this.rect(p.x, p.y - s.y / 2, s.x + t, t, color);
    this.rect(p.x - s.x / 2, p.y, t, s.y + t, color);
    this.rect(p.x + s.x / 2, p.y, t, s.y + t, color);
  }

  /** A square `size` across centred on `p`. */
  dot(p: Vec2, size: number, color: number): void {
    this.rect(p.x, p.y, size, size, color);
  }

  /** A dotted line: squares of `size` about `spacing` apart, both ends included. */
  dots(a: Vec2, b: Vec2, spacing: number, size: number, color: number): void {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.min(2000, Math.round(length / spacing)));
    for (let i = 0; i <= n; i++) this.dot({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }, size, color);
  }
}

/**
 * The kill plane the simulation will use (`Simulation::deriveKillY`): the level's `killY`, else 8 under the bounds,
 * else 8 under the lowest platform edge (a mover at the low end of its path), else none.
 */
export const KILL_MARGIN = 8;
export const killPlaneY = (draft: LevelFile): number | null => {
  if (draft.killY !== undefined && Number.isFinite(draft.killY)) return draft.killY;
  if (draft.bounds) return draft.bounds.min.y - KILL_MARGIN;
  let lowest = Infinity;
  for (const platform of draft.platforms ?? []) {
    const patrol = platform.patrol;
    // Only a usable patrol makes a mover (zero speed or length stays static).
    const moves = patrol !== undefined && patrol.speed !== 0 && (patrol.x0 !== patrol.x1 || patrol.y0 !== patrol.y1);
    const low = moves ? Math.min(patrol.y0, patrol.y1, platform.position.y) : platform.position.y;
    lowest = Math.min(lowest, low - platform.size.y / 2);
  }
  return Number.isFinite(lowest) ? lowest - KILL_MARGIN : null;
};

const center = (box: Box | null): Vec2 | null => (box ? box.position : null);

export const buildOverlay = (input: OverlayInput): OverlayQuad[] => {
  const { draft, px, view, selection, hover } = input;
  const q = new Quads();

  if (draft.bounds) {
    const { min, max } = draft.bounds;
    q.stroke({ position: { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 }, size: { x: max.x - min.x, y: max.y - min.y } }, 1.5 * px, OVERLAY_COLORS.bounds);
  }
  const killY = killPlaneY(draft);
  if (killY !== null && killY >= view.min.y && killY <= view.max.y) {
    q.rect((view.min.x + view.max.x) / 2, killY, view.max.x - view.min.x, 2 * px, OVERLAY_COLORS.killPlane);
  }

  // Triggers the game itself never draws.
  for (const checkpoint of draft.checkpoints ?? []) {
    q.fill(checkpoint, OVERLAY_COLORS.checkpointFill);
    q.stroke(checkpoint, 1.5 * px, OVERLAY_COLORS.checkpointLine);
  }
  for (const box of draft.dialogue ?? []) {
    q.fill(box, OVERLAY_COLORS.dialogueFill);
    q.stroke(box, 1.5 * px, OVERLAY_COLORS.dialogueLine);
  }

  // Patrol paths, faint; the selected one gets grips below.
  for (const kind of ['platforms', 'hazards', 'cats'] as const) {
    (draft[kind] ?? []).forEach((_, index) => {
      const ends = patrolEnds(draft, { kind, index });
      if (!ends) return;
      q.dots(ends[0], ends[1], 8 * px, 2.5 * px, OVERLAY_COLORS.patrol);
      q.dot(ends[0], 6 * px, OVERLAY_COLORS.patrolEnd);
      q.dot(ends[1], 6 * px, OVERLAY_COLORS.patrolEnd);
    });
  }

  // Plates and terminals to the door or hazard they name; the selected entity's links stand out.
  const same = (a: Selection | null, b: Selection) => a !== null && a.kind === b.kind && a.index === b.index;
  for (const link of targetLinks(draft)) {
    const from = center(entityBox(draft, link.from));
    const to = center(entityBox(draft, link.to));
    if (!from || !to) continue;
    const strong = same(selection, link.from) || same(selection, link.to);
    q.dots(from, to, (strong ? 6 : 10) * px, (strong ? 3 : 2) * px, strong ? OVERLAY_COLORS.linkSelected : OVERLAY_COLORS.link);
  }

  if (hover && !same(selection, hover)) {
    const box = entityBox(draft, hover);
    if (box) q.stroke(box, 1.5 * px, OVERLAY_COLORS.hover);
  }

  if (selection) {
    const box = entityBox(draft, selection);
    if (box) {
      q.stroke(box, 5 * px, OVERLAY_COLORS.halo);
      q.stroke(box, 2.5 * px, OVERLAY_COLORS.selected);
      if (isBoxKind(selection.kind) || selection.kind === 'payload') {
        for (const handle of HANDLES) {
          const h = handlePosition(box, handle);
          q.dot(h, 10 * px, OVERLAY_COLORS.halo);
          q.dot(h, 7 * px, OVERLAY_COLORS.handle);
        }
      }
      const ends = patrolEnds(draft, selection);
      if (ends) {
        q.dots(ends[0], ends[1], 6 * px, 3 * px, OVERLAY_COLORS.patrolHandle);
        for (const end of ends) {
          q.dot(end, 13 * px, OVERLAY_COLORS.halo);
          q.dot(end, 10 * px, OVERLAY_COLORS.patrolHandle);
        }
      }
      // A launcher's velocity as a short arrow-ish tick from its centre (the arc shows where it really goes).
      const entry = entryOf(draft, selection);
      if (selection.kind === 'launchers' && entry && entry.velocity) {
        const velocity = entry.velocity as Vec2;
        q.dots(box.position, { x: box.position.x + velocity.x * 0.1, y: box.position.y + velocity.y * 0.1 }, 5 * px, 3 * px, OVERLAY_COLORS.selected);
      }
    }
  }

  if (input.arc) {
    for (let i = 0; i < input.arc.length; i += 2) q.dot(input.arc[i], 4 * px, OVERLAY_COLORS.arc);
    const last = input.arc[input.arc.length - 1];
    if (last) q.dot(last, 8 * px, OVERLAY_COLORS.arc);
  }

  if (input.placement) {
    const color = KIND_INFO[input.placement.kind].color;
    q.fill(input.placement.box, rgbaToColor(color, 90));
    q.stroke(input.placement.box, 2 * px, rgbaToColor(color, 255));
  }

  return q.out;
};
