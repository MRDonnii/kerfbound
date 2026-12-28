// Figurer ændres aldrig på stedet, så deres streger og mål kan huskes pr. objekt.
import { getShapeBounds, shapeToPolylines } from '../geometry';
import type { Bounds, CadShape } from '../types';

let paths = new WeakMap<CadShape, Path2D>();
let bounds = new WeakMap<CadShape, Bounds>();

/** Kaldes, når tekstomrids ankommer: så har tekster fået nye streger og mål. */
export function forgetShapes(): void {
  paths = new WeakMap();
  bounds = new WeakMap();
}

export function boundsOf(shape: CadShape): Bounds {
  let found = bounds.get(shape);
  if (!found) bounds.set(shape, (found = getShapeBounds(shape)));
  return found;
}

/** Figurens streger i mm. */
export function pathOf(shape: CadShape): Path2D {
  let path = paths.get(shape);
  if (path) return path;
  path = new Path2D();
  for (const { points, closed } of shapeToPolylines(shape)) {
    if (points.length < 2) continue;
    path.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) path.lineTo(points[i].x, points[i].y);
    if (closed) path.closePath();
  }
  paths.set(shape, path);
  return path;
}
