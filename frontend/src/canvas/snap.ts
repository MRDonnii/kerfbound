// Fang: gitter, andre figurers kanter og midter, bordets kant og midte samt brugerens hjælpelinjer.
import type { Bounds, Point } from '../types';

export interface Guides {
  /** Sorterede mm-værdier, der kan fanges på. */
  xs: number[];
  ys: number[];
}

export interface SnapOptions {
  /** Hvor tæt (mm) der skal til for at fange en kant. */
  tolerance: number;
  /** Gitterets spring i mm. */
  grid: number;
}

export interface Snapped {
  point: Point;
  /** Hjælpelinjen, der blev fanget på. */
  gx?: number;
  gy?: number;
}

export function buildGuides(
  others: Pick<Bounds, 'minX' | 'minY' | 'maxX' | 'maxY'>[],
  bed: { width: number; height: number },
  extra: { x: number[]; y: number[] } = { x: [], y: [] }
): Guides {
  const xs = [0, bed.width / 2, bed.width, ...extra.x];
  const ys = [0, bed.height / 2, bed.height, ...extra.y];
  for (const b of others) {
    xs.push(b.minX, (b.minX + b.maxX) / 2, b.maxX);
    ys.push(b.minY, (b.minY + b.maxY) / 2, b.maxY);
  }
  const byValue = (a: number, b: number) => a - b;
  return { xs: xs.sort(byValue), ys: ys.sort(byValue) };
}

/** Nærmeste værdi i en sorteret liste. */
function nearest(list: number[], value: number): number | undefined {
  if (!list.length) return undefined;
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  const after = list[lo];
  const before = list[lo - 1];
  return before !== undefined && value - before <= after - value ? before : after;
}

const toGrid = (v: number, grid: number) => Number((Math.round(v / grid) * grid).toFixed(4));

/** Ét mål: først kanter inden for tolerancen, ellers gitteret. `offsets` er de punkter, der må ramme en kant. */
function snapAxis(list: number[], offsets: number[], grid: number, tolerance: number): { shift: number; guide?: number } {
  let best: { shift: number; guide?: number } | null = null;
  for (const value of offsets) {
    const found = nearest(list, value);
    if (found === undefined) continue;
    const shift = found - value;
    if (Math.abs(shift) <= tolerance && (!best || Math.abs(shift) < Math.abs(best.shift))) best = { shift, guide: found };
  }
  return best ?? { shift: grid > 0 ? toGrid(offsets[0], grid) - offsets[0] : 0 };
}

export function snapPoint(p: Point, guides: Guides, opts: SnapOptions): Snapped {
  const x = snapAxis(guides.xs, [p.x], opts.grid, opts.tolerance);
  const y = snapAxis(guides.ys, [p.y], opts.grid, opts.tolerance);
  return { point: { x: p.x + x.shift, y: p.y + y.shift }, gx: x.guide, gy: y.guide };
}

/** Flytning af en kasse: kanter og midte kan fange; ellers lægges øverste venstre hjørne på gitteret. */
export function snapMove(
  box: Pick<Bounds, 'minX' | 'minY' | 'maxX' | 'maxY'>,
  dx: number,
  dy: number,
  guides: Guides,
  opts: SnapOptions
) {
  const x = snapAxis(guides.xs, [box.minX + dx, (box.minX + box.maxX) / 2 + dx, box.maxX + dx], opts.grid, opts.tolerance);
  const y = snapAxis(guides.ys, [box.minY + dy, (box.minY + box.maxY) / 2 + dy, box.maxY + dy], opts.grid, opts.tolerance);
  return { dx: dx + x.shift, dy: dy + y.shift, gx: x.guide, gy: y.guide };
}
