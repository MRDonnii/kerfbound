import { CadShape, PathShape, Point } from '../types';
import { clip } from './clip';
import { curveSteps, groupUnits, shapeToPolylines, signedArea, uid } from './shapes';

export type CornerStyle = 'round' | 'sharp';

/** En skarp spids må højst stikke så mange offset-afstande ud; derover fladtrykkes den. */
const MITER_LIMIT = 4;

export interface Region {
  /** Fladen med ydre ringe (positiv signedArea) og huller (negativ). */
  rings: Point[][];
  open: Point[][];
  /** Figurerne, der har bidraget. */
  used: CadShape[];
  layerId: number;
}

/**
 * En enheds flade. Kun laget med den største kontur tæller, så gravering i en
 * gruppe ikke blandes ind i udskæringen. Indre konturer er huller.
 */
export function regionOf(unit: CadShape[], includeImages = false): Region {
  const parts = unit
    .filter((s) => includeImages || s.kind !== 'image')
    .map((s) => {
      const polys = shapeToPolylines(s);
      const closed = polys.filter((p) => p.closed && p.points.length >= 3).map((p) => p.points);
      const open = polys.filter((p) => !p.closed && p.points.length >= 2).map((p) => p.points);
      return { s, closed, open, area: Math.max(0, ...closed.map((r) => Math.abs(signedArea(r)))) };
    })
    .filter((p) => p.closed.length || p.open.length);
  if (!parts.length) return { rings: [], open: [], used: [], layerId: unit[0]?.layerId ?? 0 };

  const layerId = parts.reduce((a, b) => (b.area > a.area ? b : a)).s.layerId;
  const own = parts.filter((p) => p.s.layerId === layerId);
  const rings: Point[][] = [];
  for (const p of own) {
    // Skrifter bruger nonzero, så bogstaver, der overlapper, ikke får huller.
    if (p.s.kind === 'text') rings.push(...clip([p.closed], (w) => w[0] !== 0));
    else rings.push(...p.closed);
  }
  return {
    rings: clip([rings], (w) => (w[0] & 1) !== 0),
    open: own.flatMap((p) => p.open),
    used: own.map((p) => p.s),
    layerId,
  };
}

const ccw = (ring: Point[]) => (signedArea(ring) < 0 ? [...ring].reverse() : ring);

function arc(center: Point, from: Point, sweep: number, r: number): Point[] {
  const a0 = Math.atan2(from.y, from.x);
  const steps = Math.max(1, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * curveSteps(r)));
  const out: Point[] = [];
  for (let i = 1; i < steps; i++) {
    const a = a0 + (sweep * i) / steps;
    out.push({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r });
  }
  return out;
}

/** Hjørnefyld mellem to kanters forskydninger. u er kanternes retning, m forskydningens. */
function join(v: Point, u1: Point, u2: Point, m1: Point, m2: Point, r: number, corners: CornerStyle, side: number): Point[] {
  const p1 = { x: v.x + m1.x * r, y: v.y + m1.y * r };
  const p2 = { x: v.x + m2.x * r, y: v.y + m2.y * r };
  const dot = m1.x * m2.x + m1.y * m2.y;
  const cross = m1.x * m2.y - m1.y * m2.x;
  const reversal = dot < -0.999999;
  if (corners === 'round') {
    const sweep = reversal ? side * Math.PI : Math.atan2(cross, dot);
    return [v, p1, ...arc(v, m1, sweep, r), p2];
  }
  if (Math.sqrt(2 / Math.max(1e-12, 1 + dot)) <= MITER_LIMIT) {
    const k = r / (1 + dot);
    return [v, p1, { x: v.x + (m1.x + m2.x) * k, y: v.y + (m1.y + m2.y) * k }, p2];
  }
  const len = Math.hypot(m1.x + m2.x, m1.y + m2.y);
  const bis = reversal || len < 1e-9 ? u1 : { x: (m1.x + m2.x) / len, y: (m1.y + m2.y) / len };
  const t = (r * (1 - (m1.x * bis.x + m1.y * bis.y))) / (u1.x * bis.x + u1.y * bis.y);
  return [v, p1, { x: p1.x + u1.x * t, y: p1.y + u1.y * t }, { x: p2.x - u2.x * t, y: p2.y - u2.y * t }, p2];
}

/**
 * Offset af en flade (positiv = udad, negativ = indad). Huller følger med den
 * modsatte vej, og dele, der bliver mindre end afstanden, forsvinder.
 */
export function offsetRings(rings: Point[][], distance: number, corners: CornerStyle = 'round'): Point[][] {
  const r = Math.abs(distance);
  if (r < 0.001) return rings;
  const side = Math.sign(distance);
  const pieces: Point[][] = [];
  for (const ring of rings) {
    const n = ring.length;
    const u = ring.map((p, i) => {
      const q = ring[(i + 1) % n];
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      return { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
    });
    // Fladen ligger til venstre for hver kant, så udad er til højre.
    const m = u.map((d) => ({ x: d.y * side, y: -d.x * side }));
    for (let i = 0; i < n; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % n];
      const off = { x: m[i].x * r, y: m[i].y * r };
      pieces.push(ccw([p, q, { x: q.x + off.x, y: q.y + off.y }, { x: p.x + off.x, y: p.y + off.y }]));
      const h = (i - 1 + n) % n;
      const turn = u[h].x * u[i].y - u[h].y * u[i].x;
      const back = u[h].x * u[i].x + u[h].y * u[i].y;
      if (turn * side > 1e-9 || (back < 0 && Math.abs(turn) <= 1e-9)) {
        pieces.push(ccw(join(p, u[h], u[i], m[h], m[i], r, corners, side)));
      }
    }
  }
  return side > 0
    ? clip([rings, pieces], (w) => w[0] > 0 || w[1] > 0)
    : clip([rings, pieces], (w) => w[0] > 0 && w[1] <= 0);
}

/** Omridset i afstanden r omkring åbne streger. */
function bufferLines(lines: Point[][], r: number): Point[][] {
  const pieces: Point[][] = [];
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const p = line[i];
      const q = line[i + 1];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len < 1e-6) continue;
      const m = { x: (q.y - p.y) / len, y: -(q.x - p.x) / len };
      const neg = { x: -m.x, y: -m.y };
      pieces.push(
        ccw([
          { x: p.x + m.x * r, y: p.y + m.y * r },
          { x: q.x + m.x * r, y: q.y + m.y * r },
          ...arc(q, m, Math.PI, r),
          { x: q.x + neg.x * r, y: q.y + neg.y * r },
          { x: p.x + neg.x * r, y: p.y + neg.y * r },
          ...arc(p, neg, Math.PI, r),
        ])
      );
    }
  }
  return clip([pieces], (w) => w[0] > 0);
}

const da = (n: number) => String(n).replace('.', ',');

export interface OffsetOptions {
  corners?: CornerStyle;
  layerId?: number;
  /** Kun den ydre kontur, fx til udskæring uden om et motiv. */
  outerOnly?: boolean;
}

/** Offset af hver figur eller gruppe for sig. Forsvinder en enhed helt, giver den ingen sti. */
export function createOffsetShapes(shapes: CadShape[], distanceMm: number, opts: OffsetOptions = {}): PathShape[] {
  const { corners = 'round', layerId, outerOnly = false } = opts;
  return groupUnits(shapes).flatMap((unit) => {
    const region = regionOf(unit, true);
    let base = region.rings;
    if (outerOnly) base = clip([base.filter((ring) => signedArea(ring) > 0)], (w) => w[0] > 0);
    let rings = offsetRings(base, distanceMm, corners);
    if (distanceMm > 0 && region.open.length) {
      rings = clip([rings, bufferLines(region.open, distanceMm)], (w) => w[0] > 0 || w[1] > 0);
    }
    if (outerOnly) rings = rings.filter((ring) => signedArea(ring) > 0);
    const groupId = rings.length > 1 ? uid() : undefined;
    return rings.map(
      (points, i): PathShape => ({
        id: uid(),
        name: `${unit[0].name} (offset ${distanceMm > 0 ? '+' : ''}${da(distanceMm)} mm)${rings.length > 1 ? ` ${i + 1}` : ''}`,
        kind: 'path',
        layerId: layerId ?? region.layerId,
        rotation: 0,
        ...(groupId && { groupId }),
        points,
        closed: true,
      })
    );
  });
}
