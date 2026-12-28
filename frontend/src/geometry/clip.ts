// Polygon-kerne til boolean og offset. Alt regnes i heltal på et gitter på 1 µm,
// så delte kanter og berøringspunkter afgøres præcist.
import { Point } from '../types';

export type Ring = Point[];

const SCALE = 1000;
const MIN_AREA = 0.01 * SCALE * SCALE;

interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  op: number;
}

interface Edge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  w: number[];
}

const orient = (ax: number, ay: number, bx: number, by: number, px: number, py: number) =>
  (bx - ax) * (py - ay) - (by - ay) * (px - ax);

/** Deler s i (px,py), hvis punktet ligger på (eller under et gitterskridt fra) det indre af s. */
function cutAtVertex(s: Seg, px: number, py: number, cuts: number[] | undefined): number[] | undefined {
  if ((px === s.ax && py === s.ay) || (px === s.bx && py === s.by)) return cuts;
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const len2 = dx * dx + dy * dy;
  const t = (px - s.ax) * dx + (py - s.ay) * dy;
  if (t <= 0 || t >= len2) return cuts;
  const o = orient(s.ax, s.ay, s.bx, s.by, px, py);
  if (o * o > 0.49 * len2) return cuts;
  (cuts ||= []).push(px, py);
  return cuts;
}

/** Deler alle stykker, til de kun mødes i endepunkterne. */
function splitSegments(input: Seg[]): Seg[] {
  let segs = input;
  for (let pass = 0; pass < 16; pass++) {
    const n = segs.length;
    const minX = segs.map((s) => Math.min(s.ax, s.bx));
    const order = segs.map((_, i) => i).sort((i, j) => minX[i] - minX[j]);
    const cuts: (number[] | undefined)[] = new Array(n);
    let changed = false;

    for (let oi = 0; oi < n; oi++) {
      const i = order[oi];
      const a = segs[i];
      const aMaxX = Math.max(a.ax, a.bx);
      const aMinY = Math.min(a.ay, a.by);
      const aMaxY = Math.max(a.ay, a.by);
      for (let oj = oi + 1; oj < n; oj++) {
        const j = order[oj];
        if (minX[j] > aMaxX + 1) break;
        const b = segs[j];
        if (Math.max(b.ay, b.by) < aMinY - 1 || Math.min(b.ay, b.by) > aMaxY + 1) continue;

        const beforeA = cuts[i]?.length || 0;
        const beforeB = cuts[j]?.length || 0;
        cuts[i] = cutAtVertex(a, b.ax, b.ay, cuts[i]);
        cuts[i] = cutAtVertex(a, b.bx, b.by, cuts[i]);
        cuts[j] = cutAtVertex(b, a.ax, a.ay, cuts[j]);
        cuts[j] = cutAtVertex(b, a.bx, a.by, cuts[j]);
        if ((cuts[i]?.length || 0) !== beforeA || (cuts[j]?.length || 0) !== beforeB) {
          changed = true;
          continue;
        }

        const d1 = orient(a.ax, a.ay, a.bx, a.by, b.ax, b.ay);
        const d2 = orient(a.ax, a.ay, a.bx, a.by, b.bx, b.by);
        if (!((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))) continue;
        const d3 = orient(b.ax, b.ay, b.bx, b.by, a.ax, a.ay);
        const d4 = orient(b.ax, b.ay, b.bx, b.by, a.bx, a.by);
        if (!((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) continue;
        const t = d3 / (d3 - d4);
        const x = Math.round(a.ax + (a.bx - a.ax) * t);
        const y = Math.round(a.ay + (a.by - a.ay) * t);
        if ((x !== a.ax || y !== a.ay) && (x !== a.bx || y !== a.by)) {
          (cuts[i] ||= []).push(x, y);
          changed = true;
        }
        if ((x !== b.ax || y !== b.ay) && (x !== b.bx || y !== b.by)) {
          (cuts[j] ||= []).push(x, y);
          changed = true;
        }
      }
    }
    if (!changed) break;

    const next: Seg[] = [];
    for (let i = 0; i < n; i++) {
      const s = segs[i];
      const c = cuts[i];
      if (!c) {
        next.push(s);
        continue;
      }
      const dx = s.bx - s.ax;
      const dy = s.by - s.ay;
      const pts: [number, number, number][] = [];
      for (let k = 0; k < c.length; k += 2) {
        pts.push([c[k], c[k + 1], (c[k] - s.ax) * dx + (c[k + 1] - s.ay) * dy]);
      }
      pts.sort((p, q) => p[2] - q[2]);
      let px = s.ax;
      let py = s.ay;
      pts.push([s.bx, s.by, 0]);
      for (const [x, y] of pts) {
        if (x === px && y === py) continue;
        next.push({ ax: px, ay: py, bx: x, by: y, op: s.op });
        px = x;
        py = y;
      }
    }
    segs = next;
  }
  return segs;
}

/** Samler sammenfaldende stykker; w er nettoantallet pr. operand i retningen a→b. */
function mergeSegments(segs: Seg[], ops: number): Edge[] {
  const map = new Map<string, Edge>();
  for (const s of segs) {
    const forward = s.ax < s.bx || (s.ax === s.bx && s.ay < s.by);
    const e: Edge = forward
      ? { ax: s.ax, ay: s.ay, bx: s.bx, by: s.by, w: [] }
      : { ax: s.bx, ay: s.by, bx: s.ax, by: s.ay, w: [] };
    const key = `${e.ax},${e.ay},${e.bx},${e.by}`;
    let found = map.get(key);
    if (!found) {
      e.w = new Array(ops).fill(0);
      map.set(key, e);
      found = e;
    }
    found.w[s.op] += forward ? 1 : -1;
  }
  return [...map.values()].filter((e) => e.w.some((v) => v !== 0));
}

function buckets(edges: Edge[], vertical: boolean) {
  let min = Infinity;
  let max = -Infinity;
  for (const e of edges) {
    const a = vertical ? e.ax : e.ay;
    const b = vertical ? e.bx : e.by;
    min = Math.min(min, a, b);
    max = Math.max(max, a, b);
  }
  const count = Math.min(4096, Math.max(1, Math.ceil(Math.sqrt(edges.length) * 4)));
  const size = Math.max(1, (max - min + 1) / count);
  const index = (v: number) => Math.min(count - 1, Math.max(0, Math.floor((v - min) / size)));
  const list: Edge[][] = Array.from({ length: count }, () => []);
  for (const e of edges) {
    const a = vertical ? e.ax : e.ay;
    const b = vertical ? e.bx : e.by;
    const hi = index(Math.max(a, b));
    for (let i = index(Math.min(a, b)); i <= hi; i++) list[i].push(e);
  }
  return (v: number) => list[index(v)];
}

/** Vindingstallene lige til venstre for kanten (set fra a mod b). */
function windingLeft(e: Edge, near: (v: number) => Edge[], vertical: boolean): number[] {
  // Dobbelte koordinater holder midtpunktet som heltal.
  const mx = e.ax + e.bx;
  const my = e.ay + e.by;
  const w = new Array(e.w.length).fill(0);
  for (const t of near(vertical ? mx / 2 : my / 2)) {
    if (t === e) continue;
    let sign = 0;
    if (vertical) {
      if (2 * t.ax <= mx === 2 * t.bx <= mx) continue;
      const o = orient(2 * t.ax, 2 * t.ay, 2 * t.bx, 2 * t.by, mx, my);
      if (t.bx < t.ax) sign = o > 0 ? 1 : 0;
      else sign = o < 0 ? -1 : 0;
    } else {
      if (2 * t.ay <= my === 2 * t.by <= my) continue;
      const o = orient(2 * t.ax, 2 * t.ay, 2 * t.bx, 2 * t.by, mx, my);
      if (t.by > t.ay) sign = o > 0 ? 1 : 0;
      else sign = o < 0 ? -1 : 0;
    }
    if (sign) for (let k = 0; k < w.length; k++) w[k] += sign * t.w[k];
  }
  // Strålen går mod +y eller +x; ligger venstre side den modsatte vej, tælles kanten selv med.
  if (!vertical && e.by > e.ay) for (let k = 0; k < w.length; k++) w[k] += e.w[k];
  return w;
}

function traceRings(out: [number, number, number, number][]): number[][] {
  const from = new Map<string, number[]>();
  out.forEach(([ax, ay], i) => {
    const key = `${ax},${ay}`;
    const list = from.get(key);
    if (list) list.push(i);
    else from.set(key, [i]);
  });
  const used = new Uint8Array(out.length);
  const rings: number[][] = [];
  const TAU = Math.PI * 2;
  for (let start = 0; start < out.length; start++) {
    if (used[start]) continue;
    const ring: number[] = [];
    let i = start;
    do {
      used[i] = 1;
      const [ax, ay, bx, by] = out[i];
      ring.push(ax, ay);
      // Skarpeste sving mod det indre, så figurer, der kun rører i et punkt, holdes adskilt.
      const back = Math.atan2(ay - by, ax - bx);
      let best = -1;
      let bestAngle = Infinity;
      for (const c of from.get(`${bx},${by}`) || []) {
        if (used[c] && c !== start) continue;
        const [, , cx, cy] = out[c];
        const turn = (back - Math.atan2(cy - by, cx - bx) + 2 * TAU) % TAU || TAU;
        if (turn < bestAngle) {
          bestAngle = turn;
          best = c;
        }
      }
      i = best;
    } while (i >= 0 && i !== start);
    if (i === start) rings.push(ring);
  }
  return rings;
}

function cleanRing(flat: number[]): Ring | null {
  const pts: [number, number][] = [];
  for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
  for (let i = 0; i < pts.length && pts.length >= 3; ) {
    const [ax, ay] = pts[(i - 1 + pts.length) % pts.length];
    const [px, py] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const o = orient(ax, ay, bx, by, px, py);
    if (o * o <= (bx - ax) ** 2 + (by - ay) ** 2) {
      pts.splice(i, 1);
      i = Math.max(0, i - 1);
    } else i++;
  }
  if (pts.length < 3) return null;
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  if (Math.abs(area / 2) < MIN_AREA) return null;
  return pts.map(([x, y]) => ({ x: x / SCALE, y: y / SCALE }));
}

/**
 * Fladen, hvor `inside` er sand for vindingstallene (ét pr. operand). Ydre ringe
 * har positiv signedArea, huller negativ.
 */
export function clip(operands: Ring[][], inside: (winding: number[]) => boolean): Ring[] {
  const segs: Seg[] = [];
  operands.forEach((rings, op) => {
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        const ax = Math.round(p.x * SCALE);
        const ay = Math.round(p.y * SCALE);
        const bx = Math.round(q.x * SCALE);
        const by = Math.round(q.y * SCALE);
        if (ax !== bx || ay !== by) segs.push({ ax, ay, bx, by, op });
      }
    }
  });
  if (segs.length === 0) return [];

  const edges = mergeSegments(splitSegments(segs), operands.length);
  if (edges.length === 0) return [];
  const byY = buckets(edges, false);
  const byX = buckets(edges, true);
  const out: [number, number, number, number][] = [];
  for (const e of edges) {
    const shallow = Math.abs(e.bx - e.ax) > Math.abs(e.by - e.ay);
    const left = windingLeft(e, shallow ? byX : byY, shallow);
    const right = left.map((v, k) => v - e.w[k]);
    const inL = inside(left);
    if (inL === inside(right)) continue;
    out.push(inL ? [e.ax, e.ay, e.bx, e.by] : [e.bx, e.by, e.ax, e.ay]);
  }
  return traceRings(out)
    .map(cleanRing)
    .filter((r): r is Ring => r !== null);
}
