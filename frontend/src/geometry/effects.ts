import { CadShape, PathShape, Point } from '../types';
import { convertToPaths, groupUnits, moveShape, signedArea, uid } from './shapes';
import { createOffsetShapes } from './offset';

export function createMultiOutline(shapes: CadShape[], distancesMm: number[], layerId: number): PathShape[] {
  return distancesMm.flatMap((d) => createOffsetShapes(shapes, d, { layerId, outerOnly: true }));
}

/** Forskudt kopi bag figurerne. Billeder og tekst uden omrids får ingen skygge. */
export function createBlockShadow(shapes: CadShape[], dxMm: number, dyMm: number, layerId: number): CadShape[] {
  const groupId = uid();
  return shapes.flatMap(convertToPaths).map((s) => ({
    ...moveShape(s, dxMm, dyMm),
    id: uid(),
    name: `${s.name} (skygge)`,
    layerId,
    groupId,
    locked: false,
  }));
}

/** Fjerner gentagne og overflødige punkter på rette linjer. */
function simplify(points: Point[]): Point[] {
  const out = [...points];
  for (let i = 0; i < out.length && out.length > 3; ) {
    const a = out[(i - 1 + out.length) % out.length];
    const p = out[i];
    const b = out[(i + 1) % out.length];
    const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x);
    const dot = (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y);
    if (Math.hypot(p.x - a.x, p.y - a.y) < 1e-6 || (Math.abs(cross) < 1e-6 && dot >= 0)) {
      out.splice(i, 1);
      i = Math.max(0, i - 1);
    } else i++;
  }
  return out;
}

/**
 * Retter én lukket kontur til en ny pladetykkelse. Ydre mål ændres ikke:
 * slidser med bredden `from` får begge vægge flyttet, og indhak med dybden
 * `from` (fingersamlinger) får hele bunden flyttet indad.
 */
function adjustContour(input: Point[], from: number, to: number, tol: number): { points: Point[]; count: number } {
  const pts = simplify(input);
  const n = pts.length;
  const delta = to - from;
  const orientation = Math.sign(signedArea(pts));
  const edge = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    return { len, x: (q.x - p.x) / len, y: (q.y - p.y) / len };
  });
  const at = (i: number) => edge[(i + n) % n];
  const isT = (i: number) => Math.abs(at(i).len - from) <= tol;
  const perpendicular = (i: number, j: number) => Math.abs(at(i).x * at(j).x + at(i).y * at(j).y) < 0.02;
  // Et indadgående hjørne drejer modsat konturens omløb.
  const reflex = (v: number) => (at(v - 1).x * at(v).y - at(v - 1).y * at(v).x) * orientation < -0.02;
  const move = pts.map(() => ({ x: 0, y: 0 }));
  const shift = (v: number, x: number, y: number) => {
    move[(v + n) % n].x += x;
    move[(v + n) % n].y += y;
  };

  // Rektangulært hul: den side, der svarer til pladen, ændres om midten.
  if (n === 4 && [0, 1, 2, 3].every((i) => perpendicular(i, i + 1))) {
    const narrow = edge[0].len <= edge[1].len ? 0 : 1;
    if (!isT(narrow)) return { points: input, count: 0 };
    const u = edge[narrow];
    for (const v of [narrow, narrow + 3]) shift(v, (-u.x * delta) / 2, (-u.y * delta) / 2);
    for (const v of [narrow + 1, narrow + 2]) shift(v, (u.x * delta) / 2, (u.y * delta) / 2);
    return { points: pts.map((p, i) => ({ x: p.x + move[i].x, y: p.y + move[i].y })), count: 1 };
  }

  let count = 0;
  // Et trin går fra ét niveau til et andet: ét indadgående og ét udadgående hjørne.
  const step = (i: number) => isT(i) && reflex(i) !== reflex(i + 1);
  // Bunden af et indhak har et trin af pladens tykkelse ved et indadgående hjørne.
  const depth = edge.map(
    (_, i) =>
      (step(i - 1) && perpendicular(i - 1, i) && reflex(i)) ||
      (step(i + 1) && perpendicular(i, i + 1) && reflex(i + 1))
  );
  for (let i = 0; i < n; i++) {
    if (!depth[i]) continue;
    const inward = { x: -at(i).y * orientation, y: at(i).x * orientation };
    shift(i, inward.x * delta, inward.y * delta);
    shift(i + 1, inward.x * delta, inward.y * delta);
    count++;
  }
  // En slids har en bund af pladens tykkelse mellem to længere vægge.
  for (let i = 0; i < n; i++) {
    const walls = at(i - 1).x * at(i + 1).x + at(i - 1).y * at(i + 1).y < -0.99;
    if (!isT(i) || isT(i - 1) || isT(i + 1) || depth[i] || !walls || !reflex(i) || !reflex(i + 1)) continue;
    const u = at(i);
    for (const v of [i - 1, i]) shift(v, (-u.x * delta) / 2, (-u.y * delta) / 2);
    for (const v of [i + 1, i + 2]) shift(v, (u.x * delta) / 2, (u.y * delta) / 2);
    count++;
  }
  if (!count) return { points: input, count: 0 };
  return { points: pts.map((p, i) => ({ x: p.x + move[i].x, y: p.y + move[i].y })), count };
}

export function adjustSlotThickness(
  shapes: CadShape[],
  oldThicknessMm: number,
  newThicknessMm: number,
  toleranceMm = 0.25
): { shapes: CadShape[]; adjustedCount: number } {
  let adjustedCount = 0;
  const locked = new Set(groupUnits(shapes).filter((u) => u.some((s) => s.locked)).flat());
  const next = shapes.map((s): CadShape => {
    if (locked.has(s)) return s;
    if (s.kind === 'rect') {
      const narrow = s.width <= s.height ? 'width' : 'height';
      if (Math.abs(s[narrow] - oldThicknessMm) > toleranceMm) return s;
      adjustedCount++;
      const grow = newThicknessMm - oldThicknessMm;
      return narrow === 'width'
        ? { ...s, x: s.x - grow / 2, width: s.width + grow }
        : { ...s, y: s.y - grow / 2, height: s.height + grow };
    }
    if (s.kind !== 'path' || !s.closed || s.points.length < 4) return s;
    const res = adjustContour(s.points, oldThicknessMm, newThicknessMm, toleranceMm);
    adjustedCount += res.count;
    return res.count ? { ...s, points: res.points } : s;
  });
  return { shapes: next, adjustedCount };
}
