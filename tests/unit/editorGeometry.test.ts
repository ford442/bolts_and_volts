import { describe, expect, it } from 'vitest';
import { openDraft } from '../../src/editor/document';
import {
  boxContains,
  boxFromCorners,
  handleAt,
  handlePosition,
  hitTest,
  patrolEndAt,
  resizeBox,
  snap,
  snapVec,
} from '../../src/editor/geometry';
import { canRedo, canUndo, commit, createHistory, redo, undo } from '../../src/editor/history';
import { clampWidth, frameRect, frameRectIn, MAX_VIEW_WIDTH, toWorld, visibleGridStep, zoomAround } from '../../src/editor/view';

const box = (x: number, y: number, w = 1, h = 1) => ({ position: { x, y }, size: { x: w, y: h } });

describe('snapping', () => {
  it('rounds to the grid, and only to 1e-4 with no grid', () => {
    expect(snap(1.13, 0.25)).toBe(1.25);
    expect(snap(-0.12, 0.25)).toBe(0);
    expect(Object.is(snap(-0.12, 0.25), -0)).toBe(false);
    expect(snap(1.123456, 0)).toBe(1.1235);
    expect(snapVec({ x: 0.6, y: -1.4 }, 1)).toEqual({ x: 1, y: -1 });
  });
});

describe('hitTest', () => {
  const { draft } = openDraft({
    spawn: { x: 0, y: 0.5 },
    platforms: [box(5, 0, 20, 0.4), box(10, 3, 4, 4)],
    goals: [box(10, 3)],
    hazards: [box(6, 0.1, 0.5, 0.2)],
  });

  it('picks the smallest thing under the point', () => {
    expect(hitTest(draft, { x: 10, y: 3 }, 0)).toEqual({ kind: 'goals', index: 0 });
    expect(hitTest(draft, { x: 11.5, y: 3 }, 0)).toEqual({ kind: 'platforms', index: 1 });
    expect(hitTest(draft, { x: 6, y: 0.15 }, 0)).toEqual({ kind: 'hazards', index: 0 });
  });

  it('puts the spawn first and misses empty space', () => {
    expect(hitTest(draft, { x: 0, y: 0.2 }, 0)).toEqual({ kind: 'spawn', index: 0 });
    expect(hitTest(draft, { x: -20, y: 9 }, 0)).toBeNull();
  });

  it('reaches a thin platform within the slop', () => {
    expect(hitTest(draft, { x: 14, y: 0.25 }, 0)).toBeNull();
    expect(hitTest(draft, { x: 14, y: 0.25 }, 0.1)).toEqual({ kind: 'platforms', index: 0 });
    expect(boxContains(box(0, 0), { x: 0.55, y: 0 }, 0.05)).toBe(true);
  });
});

describe('handles and resizing', () => {
  const b = box(0, 0, 4, 2);

  it('places the grips on the corners and edge midpoints, corners winning', () => {
    expect(handlePosition(b, 'ne')).toEqual({ x: 2, y: 1 });
    expect(handlePosition(b, 's')).toEqual({ x: 0, y: -1 });
    expect(handleAt(b, { x: 2.05, y: 0.95 }, 0.1)).toBe('ne');
    expect(handleAt(b, { x: -2, y: 0.05 }, 0.1)).toBe('w');
    expect(handleAt(b, { x: 0, y: 0 }, 0.1)).toBeNull();
  });

  it('moves only the named edges, never below the minimum size', () => {
    expect(resizeBox(b, 'e', { x: 3, y: 9 }, 0.25)).toEqual(box(0.5, 0, 5, 2));
    expect(resizeBox(b, 'sw', { x: -3, y: -2 }, 0.25)).toEqual(box(-0.5, -0.5, 5, 3));
    expect(resizeBox(b, 'n', { x: 0, y: -5 }, 0.25)).toEqual(box(0, -0.875, 4, 0.25));
  });

  it('builds a box from two dragged corners', () => {
    expect(boxFromCorners({ x: 2, y: 1 }, { x: -1, y: 0 }, 0.25)).toEqual(box(0.5, 0.5, 3, 1));
    expect(boxFromCorners({ x: 0, y: 0 }, { x: 0, y: 0 }, 0.5)).toEqual(box(0.25, 0.25, 0.5, 0.5));
  });

  it('finds the patrol end under the pointer', () => {
    const { draft } = openDraft({ platforms: [{ ...box(0, 0), patrol: { x0: -2, y0: 0, x1: 2, y1: 1, speed: 1 } }] });
    const selection = { kind: 'platforms' as const, index: 0 };
    expect(patrolEndAt(draft, selection, { x: 2.1, y: 1 }, 0.2)).toBe(1);
    expect(patrolEndAt(draft, selection, { x: -2, y: 0.1 }, 0.2)).toBe(0);
    expect(patrolEndAt(draft, selection, { x: 0, y: 0 }, 0.2)).toBeNull();
  });
});

describe('view', () => {
  it('maps canvas fractions to world points around the centre', () => {
    const view = { center: { x: 10, y: 2 }, width: 20 };
    expect(toWorld(view, 0.5, 0.5, 2)).toEqual({ x: 10, y: 2 });
    expect(toWorld(view, 1, 0, 2)).toEqual({ x: 20, y: 7 });
  });

  it('zooms around the anchor, within limits', () => {
    const view = { center: { x: 0, y: 0 }, width: 10 };
    const zoomed = zoomAround(view, { x: 5, y: 0 }, 2);
    expect(zoomed).toEqual({ center: { x: -5, y: 0 }, width: 20 });
    expect(clampWidth(1e6)).toBe(MAX_VIEW_WIDTH);
  });

  it('frames a rectangle and thins the grid when zoomed out', () => {
    expect(frameRect({ min: { x: 0, y: 0 }, max: { x: 20, y: 2 } }, 2, 0)).toEqual({ center: { x: 10, y: 1 }, width: 20 });
    expect(visibleGridStep(0.25, 0.01)).toBe(0.25);
    expect(visibleGridStep(0.25, 0.2)).toBe(4);
  });

  it('frames a rectangle into the part of the canvas the panels leave free', () => {
    const rect = { min: { x: 0, y: 0 }, max: { x: 20, y: 2 } };
    const view = frameRectIn(rect, 1000, 500, { left: 200, top: 0, right: 1000, bottom: 500 }, 0);
    expect(view.width).toBeCloseTo(25);
    expect(view.center.x).toBeCloseTo(7.5);
    expect(view.center.y).toBeCloseTo(1);
    // The rectangle's left edge lands on the free area's left edge (pixel 200), its right edge on the canvas edge.
    const pixel = (x: number) => (x - view.center.x) / (view.width / 1000) + 500;
    expect(pixel(0)).toBeCloseTo(200);
    expect(pixel(20)).toBeCloseTo(1000);
    // Too little room left: the whole canvas.
    expect(frameRectIn(rect, 1000, 500, { left: 0, top: 0, right: 300, bottom: 500 }, 0)).toEqual({ center: { x: 10, y: 1 }, width: 20 });
  });
});

describe('history', () => {
  it('undoes and redoes whole documents, and a new commit drops the redo list', () => {
    let h = createHistory('a');
    h = commit(h, 'b');
    h = commit(h, 'c');
    expect(commit(h, 'c')).toBe(h);
    h = undo(h);
    expect(h.present).toBe('b');
    expect(canRedo(h)).toBe(true);
    h = redo(h);
    expect(h.present).toBe('c');
    h = undo(undo(h));
    expect(h.present).toBe('a');
    expect(canUndo(h)).toBe(false);
    expect(undo(h)).toBe(h);
    h = commit(h, 'z');
    expect(canRedo(h)).toBe(false);
    expect(h.past).toEqual(['a']);
  });

  it('keeps at most the limit of steps', () => {
    let h = createHistory(0);
    for (let i = 1; i <= 10; i++) h = commit(h, i, 3);
    expect(h.past).toEqual([7, 8, 9]);
  });
});
