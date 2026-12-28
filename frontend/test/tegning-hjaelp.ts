import assert from 'node:assert/strict';
import { CadShape, PathShape, Point } from '../src/types';
import { getSelectionBounds, signedArea } from '../src/geometry/shapes';

let next = 0;
const base = (extra: object) => ({ id: `s${++next}`, name: `s${next}`, layerId: 0, rotation: 0, ...extra });

export const rect = (x: number, y: number, width: number, height: number, extra: object = {}): CadShape =>
  ({ ...base(extra), kind: 'rect', x, y, width, height, cornerRadius: 0 }) as CadShape;
export const circle = (cx: number, cy: number, r: number, extra: object = {}): CadShape =>
  ({ ...base(extra), kind: 'ellipse', cx, cy, rx: r, ry: r }) as CadShape;
export const line = (x1: number, y1: number, x2: number, y2: number, extra: object = {}): CadShape =>
  ({ ...base(extra), kind: 'line', x1, y1, x2, y2 }) as CadShape;
export const path = (pts: [number, number][], closed = true, extra: object = {}): PathShape =>
  ({ ...base(extra), kind: 'path', closed, points: pts.map(([x, y]) => ({ x, y })) }) as PathShape;
export const text = (x: number, y: number, value: string, extra: object = {}): CadShape =>
  ({ ...base(extra), kind: 'text', x, y, text: value, fontSize: 10, fontFamily: 'sans-serif', letterSpacing: 0 }) as CadShape;

export const near = (actual: number, expected: number, tol = 0.01, what = '') =>
  assert.ok(Math.abs(actual - expected) <= tol, `${what} forventede ${expected}, fik ${actual}`);

/** Kassen som [minX, minY, bredde, højde]. */
export function box(shapes: CadShape[], expected: [number, number, number, number], tol = 0.01) {
  const b = getSelectionBounds(shapes)!;
  [b.minX, b.minY, b.width, b.height].forEach((v, i) => near(v, expected[i], tol, `kasse[${i}]`));
}

export const area = (rings: (Point[] | PathShape)[]) =>
  rings.reduce((sum, r) => sum + signedArea(Array.isArray(r) ? r : r.points), 0);

export function inside(p: Point, ring: Point[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) hit = !hit;
  }
  return hit;
}

/** Ingen to ikke-nabokanter må krydse hinanden. */
export function simple(ring: Point[]): boolean {
  const o = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b, c, d] = [ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]];
      if (o(a, b, c) * o(a, b, d) < -1e-9 && o(c, d, a) * o(c, d, b) < -1e-9) return false;
    }
  }
  return true;
}
