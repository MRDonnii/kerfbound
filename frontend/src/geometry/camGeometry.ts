// Ren geometri til skæring: indlejring, kerf, fyld, offset-fyld, sammensmeltning og klip.
import { Bounds, Point } from '../types';
import { signedArea } from './shapes';

export interface Contour {
  pts: Point[]; // lukkede konturer gentager ikke første punkt
  closed: boolean;
}

const SAME = 1e-6;
const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

/** Fjerner gentagne punkter og lukker en kontur, hvis enderne mødes. */
export function cleanContour(points: Point[], closed: boolean): Contour | null {
  const pts: Point[] = [];
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (!pts.length || dist(pts[pts.length - 1], p) > SAME) pts.push(p);
  }
  let isClosed = closed;
  if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 0.01) {
    pts.pop();
    isClosed = true;
  }
  if (pts.length < 2) return null;
  return { pts, closed: isClosed && pts.length > 2 };
}

export function boundsOf(points: Iterable<Point>): Bounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function pathLength(c: Contour): number {
  let l = 0;
  for (let i = 1; i < c.pts.length; i++) l += dist(c.pts[i - 1], c.pts[i]);
  return c.closed ? l + dist(c.pts[c.pts.length - 1], c.pts[0]) : l;
}

function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - a.x - dx * t, py - a.y - dy * t);
}

const onBoundary = (p: Point, poly: Point[]) =>
  poly.some((a, i) => distToSegment(p.x, p.y, a, poly[(i + 1) % poly.length]) < 1e-3);

/** Op til `max` prøvepunkter spredt over konturen (kantmidter og hjørner). */
function samples(c: Contour, max = 24): Point[] {
  const n = c.closed ? c.pts.length : c.pts.length - 1;
  const step = Math.max(1, Math.ceil(n / (max / 2)));
  const out: Point[] = [];
  for (let i = 0; i < n; i += step) {
    const a = c.pts[i], b = c.pts[(i + 1) % c.pts.length];
    out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, a);
  }
  return out;
}

export interface Ringed extends Contour {
  bounds: Bounds;
  area: number; // 0 for åbne
}

export function measure(c: Contour): Ringed {
  return { ...c, bounds: boundsOf(c.pts), area: c.closed ? Math.abs(signedArea(c.pts)) : 0 };
}

const boxInside = (inner: Bounds, outer: Bounds) =>
  inner.minX >= outer.minX - 1e-3 && inner.minY >= outer.minY - 1e-3 &&
  inner.maxX <= outer.maxX + 1e-3 && inner.maxY <= outer.maxY + 1e-3;

/** Ligger `inner` helt inden i den lukkede kontur `outer`? (bruges til indlejringstræet) */
export function contains(outer: Ringed, inner: Ringed): boolean {
  if (!outer.closed || outer === inner || outer.area <= inner.area + 1e-6) return false;
  if (!boxInside(inner.bounds, outer.bounds)) return false;
  const pts = samples(inner, 12).filter((p) => !onBoundary(p, outer.pts));
  if (!pts.length) return false;
  return pts.filter((p) => pointInPolygon(p, outer.pts)).length * 2 > pts.length;
}

/** Ligger noget af `item` inde i `outer`? (så må `outer` ikke skæres før `item`) */
export function reachesInside(outer: Ringed, item: Ringed): boolean {
  if (!outer.closed) return false;
  const a = outer.bounds, b = item.bounds;
  if (b.minX >= a.maxX || b.maxX <= a.minX || b.minY >= a.maxY || b.maxY <= a.minY) return false;
  return samples(item).some((p) => !onBoundary(p, outer.pts) && pointInPolygon(p, outer.pts));
}

/**
 * Forskyder en lukket kontur: positiv afstand udad, negativ indad.
 * Returnerer null, når figuren er for lille til at blive forskudt indad.
 */
export function offsetClosed(pts: Point[], distance: number): Point[] | null {
  const b = boundsOf(pts);
  if (distance < 0 && -2 * distance >= Math.min(b.width, b.height)) return null;
  const s = signedArea(pts) >= 0 ? 1 : -1;
  const n = pts.length;
  const normals = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    const l = dist(p, q) || 1;
    return { x: (s * (q.y - p.y)) / l, y: (-s * (q.x - p.x)) / l };
  });
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = normals[(i - 1 + n) % n], c = normals[i];
    const dot = a.x * c.x + a.y * c.y;
    if (dot < -0.75) {
      // Spidse hjørner affases i stedet for at få en lang spids.
      out.push({ x: p.x + a.x * distance, y: p.y + a.y * distance }, { x: p.x + c.x * distance, y: p.y + c.y * distance });
    } else {
      const k = distance / (1 + dot);
      out.push({ x: p.x + (a.x + c.x) * k, y: p.y + (a.y + c.y) * k });
    }
  }
  return out;
}

/**
 * Lige/ulige-fyld af alle konturer på én gang. Kalder `row` for hver scanlinje med
 * de stykker, der ligger inde i figurerne (sorteret), i konturernes eget koordinatsystem.
 */
export function scanFill(
  contours: Contour[],
  interval: number,
  angleDeg: number,
  row: (spans: [Point, Point][]) => void
): void {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const to = (p: Point) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c });
  const back = (x: number, y: number) => ({ x: x * c - y * s, y: x * s + y * c });
  const edges: { y0: number; y1: number; x0: number; k: number }[] = [];
  let minY = Infinity, maxY = -Infinity;
  for (const contour of contours) {
    if (!contour.closed) continue;
    const pts = contour.pts.map(to);
    for (let i = 0; i < pts.length; i++) {
      let a = pts[i], b = pts[(i + 1) % pts.length];
      minY = Math.min(minY, a.y);
      maxY = Math.max(maxY, a.y);
      if (a.y === b.y) continue;
      if (a.y > b.y) [a, b] = [b, a];
      edges.push({ y0: a.y, y1: b.y, x0: a.x, k: (b.x - a.x) / (b.y - a.y) });
    }
  }
  if (!edges.length) return;
  edges.sort((a, b) => a.y0 - b.y0);
  let next = 0;
  let active: typeof edges = [];
  const rows = Math.max(1, Math.round((maxY - minY) / interval));
  for (let r = 0; r < rows; r++) {
    const y = minY + (r + 0.5) * interval;
    while (next < edges.length && edges[next].y0 <= y) active.push(edges[next++]);
    active = active.filter((e) => e.y1 > y);
    const xs = active.map((e) => e.x0 + (y - e.y0) * e.k).sort((a, b) => a - b);
    const spans: [Point, Point][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 0.01) spans.push([back(xs[i], y), back(xs[i + 1], y)]);
    }
    if (spans.length) row(spans);
  }
}

/** Douglas-Peucker uden rekursion. */
function simplify(pts: Point[], eps: number): Point[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    let max = 0, idx = 0;
    for (let i = i0 + 1; i < i1; i++) {
      const d = distToSegment(pts[i].x, pts[i].y, pts[i0], pts[i1]);
      if (d > max) { max = d; idx = i; }
    }
    if (max > eps) {
      keep[idx] = 1;
      stack.push([i0, idx], [idx, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Ringene til offset-fyld: konturerne forskudt indad med `interval` ad gangen, med huller
 * respekteret. Regnes på et afstandsfelt, så ringe aldrig vender vrangen ud eller krydser.
 */
export function insetRings(contours: Contour[], interval: number): Contour[] {
  const closed = contours.filter((c) => c.closed);
  if (!closed.length) return [];
  const b = boundsOf(closed.flatMap((c) => c.pts));
  let h = Math.min(0.25, Math.max(0.04, interval / 3));
  h = Math.max(h, Math.sqrt((b.width * b.height) / 3e6));
  const nx = Math.ceil(b.width / h) + 4, ny = Math.ceil(b.height / h) + 4;
  const ox = b.minX - 1.5 * h, oy = b.minY - 1.5 * h;

  const segs: [Point, Point][] = [];
  for (const c of closed) c.pts.forEach((p, i) => segs.push([p, c.pts[(i + 1) % c.pts.length]]));
  const d = new Float32Array(nx * ny).fill(Infinity);
  const near = new Int32Array(nx * ny).fill(-1);
  const relax = (x: number, y: number, seg: number) => {
    const i = y * nx + x;
    const v = distToSegment(ox + x * h, oy + y * h, segs[seg][0], segs[seg][1]);
    if (v < d[i]) { d[i] = v; near[i] = seg; }
  };
  segs.forEach(([p, q], si) => {
    const pieces = Math.max(1, Math.ceil(dist(p, q) / (4 * h)));
    for (let k = 0; k < pieces; k++) {
      const ax = p.x + ((q.x - p.x) * k) / pieces, bx = p.x + ((q.x - p.x) * (k + 1)) / pieces;
      const ay = p.y + ((q.y - p.y) * k) / pieces, by = p.y + ((q.y - p.y) * (k + 1)) / pieces;
      const x1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) - ox) / h) + 1);
      const y1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by) - oy) / h) + 1);
      for (let y = Math.max(0, Math.floor((Math.min(ay, by) - oy) / h) - 1); y <= y1; y++)
        for (let x = Math.max(0, Math.floor((Math.min(ax, bx) - ox) / h) - 1); x <= x1; x++) relax(x, y, si);
    }
  });
  for (const dir of [1, -1]) {
    const around = [[-dir, 0], [0, -dir], [-dir, -dir], [dir, -dir]];
    for (let j = 0; j < ny; j++) {
      const y = dir > 0 ? j : ny - 1 - j;
      for (let i = 0; i < nx; i++) {
        const x = dir > 0 ? i : nx - 1 - i;
        for (const [dx, dy] of around) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
          const seg = near[yy * nx + xx];
          if (seg >= 0 && seg !== near[y * nx + x]) relax(x, y, seg);
        }
      }
    }
  }
  // Fortegn efter lige/ulige-reglen: negativt udenfor og i huller.
  let max = 0;
  for (let y = 0; y < ny; y++) {
    const py = oy + y * h;
    const xs: number[] = [];
    for (const [p, q] of segs) if (p.y > py !== q.y > py) xs.push(p.x + ((py - p.y) * (q.x - p.x)) / (q.y - p.y));
    xs.sort((a, c) => a - c);
    let k = 0;
    for (let x = 0; x < nx; x++) {
      const px = ox + x * h;
      while (k < xs.length && xs[k] < px) k++;
      const i = y * nx + x;
      if (k % 2 === 0) d[i] = -d[i];
      else if (d[i] > max) max = d[i];
    }
  }

  const rings: Contour[] = [];
  for (let level = interval; level < max; level += interval) {
    for (const pts of isoLines(d, nx, ny, level)) {
      const world = pts.map((p) => ({ x: ox + p.x * h, y: oy + p.y * h }));
      const ring = cleanContour(simplify(world, h / 4), true);
      if (ring && ring.closed && pathLength(ring) > interval) rings.push(ring);
    }
  }
  return rings;
}

/** Marching squares: niveaukurver i gitterkoordinater. */
function isoLines(f: Float32Array, nx: number, ny: number, level: number): Point[][] {
  const links = new Map<number, number[]>();
  const points = new Map<number, Point>();
  const lerp = (a: number, b: number) => (level - a) / (b - a);
  for (let y = 0; y < ny - 1; y++) {
    for (let x = 0; x < nx - 1; x++) {
      const i = y * nx + x;
      const v = [f[i], f[i + 1], f[i + nx + 1], f[i + nx]];
      const code = v.reduce((m, val, k) => m | (val >= level ? 1 << k : 0), 0);
      if (code === 0 || code === 15) continue;
      // Kanter: 0 top, 1 højre, 2 bund, 3 venstre.
      const ids = [i * 2, (i + 1) * 2 + 1, (i + nx) * 2, i * 2 + 1];
      const cross = [0, 1, 2, 3].filter((e) => v[e] >= level !== v[(e + 1) % 4] >= level);
      for (const e of cross) {
        if (points.has(ids[e])) continue;
        points.set(
          ids[e],
          e === 0 ? { x: x + lerp(v[0], v[1]), y }
          : e === 1 ? { x: x + 1, y: y + lerp(v[1], v[2]) }
          : e === 2 ? { x: x + lerp(v[3], v[2]), y: y + 1 }
          : { x, y: y + lerp(v[0], v[3]) }
        );
      }
      const join = (a: number, b: number) => {
        for (const [p, q] of [[ids[a], ids[b]], [ids[b], ids[a]]]) {
          const list = links.get(p);
          if (list) list.push(q);
          else links.set(p, [q]);
        }
      };
      if (cross.length === 2) join(cross[0], cross[1]);
      else if ((v[0] + v[1] + v[2] + v[3]) / 4 >= level === v[0] >= level) {
        join(0, 1);
        join(2, 3);
      } else {
        join(3, 0);
        join(1, 2);
      }
    }
  }
  const lines: Point[][] = [];
  const used = new Set<number>();
  for (const start of links.keys()) {
    if (used.has(start)) continue;
    const line: Point[] = [];
    let cur: number | undefined = start;
    while (cur !== undefined) {
      used.add(cur);
      line.push(points.get(cur)!);
      cur = links.get(cur)!.find((n) => !used.has(n));
    }
    if (line.length > 2) {
      line.push(line[0]);
      lines.push(line);
    }
  }
  return lines;
}

/** Omridset af foreningen af akseparallelle rektangler (fx felterne i en QR-kode). */
export function unionRects(rects: Bounds[]): Contour[] {
  const snap = (v: number) => Math.round(v * 1e4) / 1e4;
  const xs = [...new Set(rects.flatMap((r) => [snap(r.minX), snap(r.maxX)]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap((r) => [snap(r.minY), snap(r.maxY)]))].sort((a, b) => a - b);
  const xi = new Map(xs.map((v, i) => [v, i]));
  const yi = new Map(ys.map((v, i) => [v, i]));
  const w = xs.length - 1, h = ys.length - 1;
  const cell = new Uint8Array(Math.max(0, w * h));
  for (const r of rects)
    for (let y = yi.get(snap(r.minY))!; y < yi.get(snap(r.maxY))!; y++)
      for (let x = xi.get(snap(r.minX))!; x < xi.get(snap(r.maxX))!; x++) cell[y * w + x] = 1;
  const filled = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && cell[y * w + x] === 1;

  type Edge = { x: number; y: number; dx: number; dy: number; used: boolean };
  const from = new Map<string, Edge[]>();
  const all: Edge[] = [];
  const add = (x: number, y: number, dx: number, dy: number) => {
    const e = { x, y, dx, dy, used: false };
    all.push(e);
    const key = `${x},${y}`;
    from.set(key, [...(from.get(key) ?? []), e]);
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) add(x, y, 1, 0);
      if (!filled(x + 1, y)) add(x + 1, y, 0, 1);
      if (!filled(x, y + 1)) add(x + 1, y + 1, -1, 0);
      if (!filled(x - 1, y)) add(x, y + 1, 0, -1);
    }
  const out: Contour[] = [];
  for (const first of all) {
    if (first.used) continue;
    const pts: Point[] = [];
    let e: Edge | undefined = first;
    let prev: Edge | undefined;
    while (e && !e.used) {
      e.used = true;
      if (!prev || prev.dx !== e.dx || prev.dy !== e.dy) pts.push({ x: xs[e.x], y: ys[e.y] });
      prev = e;
      const next: Edge[] = (from.get(`${e.x + e.dx},${e.y + e.dy}`) ?? []).filter((n) => !n.used);
      // Mødes to felter kun i et hjørne, drejes til højre, så konturerne ikke krydser.
      const turn: Edge = e;
      e = next.find((n) => n.dx === -turn.dy && n.dy === turn.dx) ?? next[0];
    }
    if (prev && prev.dx === first.dx && prev.dy === first.dy) pts.shift();
    out.push({ pts, closed: true });
  }
  return out;
}

/** Klipper en kontur til halvplanet x <= limit (below) eller x >= limit. Konkave figurer giver flere stykker. */
export function clipHalf(c: Contour, limit: number, below: boolean): Contour[] {
  const at = limit + (below ? 1e-7 : -1e-7);
  const inside = (p: Point) => (below ? p.x <= at : p.x >= at);
  const cross = (a: Point, b: Point): Point => ({ x: limit, y: a.y + ((at - a.x) / (b.x - a.x)) * (b.y - a.y) });
  if (c.pts.every(inside)) return [c];
  if (!c.pts.some(inside)) return [];
  const n = c.pts.length;
  const startAt = c.closed ? c.pts.findIndex((p) => !inside(p)) : 0;
  const pts = c.pts.map((_, i) => c.pts[(i + startAt) % n]);
  const chains: Point[][] = [];
  let chain: Point[] | null = inside(pts[0]) ? [pts[0]] : null;
  for (let i = 1; i < (c.closed ? n + 1 : n); i++) {
    const a = pts[i - 1], b = pts[i % n];
    if (inside(b)) {
      if (!chain) chain = [cross(a, b)];
      chain.push(b);
    } else if (chain) {
      chain.push(cross(a, b));
      chains.push(chain);
      chain = null;
    }
  }
  if (chain) chains.push(chain);
  if (!c.closed) return chains.map((p) => cleanContour(p, false)).filter((x): x is Contour => !!x);

  // Skæringspunkterne parres langs klippelinjen; hvert par er en kant inde i figuren.
  const ends = chains.flatMap((ch, i) => [
    { i, entry: true, y: ch[0].y },
    { i, entry: false, y: ch[ch.length - 1].y },
  ]);
  ends.sort((a, b) => a.y - b.y);
  const nextChain = new Map<number, number>();
  for (let k = 0; k + 1 < ends.length; k += 2) {
    const [p, q] = ends[k].entry ? [ends[k + 1], ends[k]] : [ends[k], ends[k + 1]];
    if (!p.entry && q.entry) nextChain.set(p.i, q.i);
  }
  const done = new Set<number>();
  const out: Contour[] = [];
  chains.forEach((_, i) => {
    const poly: Point[] = [];
    let k: number | undefined = i;
    while (k !== undefined && !done.has(k)) {
      done.add(k);
      poly.push(...chains[k]);
      k = nextChain.get(k);
    }
    const piece = poly.length > 2 ? cleanContour(poly, true) : null;
    if (piece) out.push(piece);
  });
  return out;
}

/** Stykkerne af den vandrette linje y (fra 0 til `length`), der holder `gap` afstand til alle figurer. */
export function freeSpans(contours: Contour[], y: number, length: number, gap: number): [number, number][] {
  const blocked: [number, number][] = [];
  for (const c of contours) {
    const xs: number[] = [];
    const n = c.closed ? c.pts.length : c.pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = c.pts[i], b = c.pts[(i + 1) % c.pts.length];
      if (c.closed && a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      // Den del af kanten, der ligger inden for afstanden til linjen.
      let t0 = 0, t1 = 1;
      if (a.y !== b.y) {
        const u = (y - gap - a.y) / (b.y - a.y), v = (y + gap - a.y) / (b.y - a.y);
        t0 = Math.max(0, Math.min(u, v));
        t1 = Math.min(1, Math.max(u, v));
      } else if (Math.abs(a.y - y) > gap) continue;
      if (t0 > t1) continue;
      const x0 = a.x + (b.x - a.x) * t0, x1 = a.x + (b.x - a.x) * t1;
      blocked.push([Math.min(x0, x1) - gap, Math.max(x0, x1) + gap]);
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) blocked.push([xs[i] - gap, xs[i + 1] + gap]);
  }
  blocked.sort((a, b) => a[0] - b[0]);
  const free: [number, number][] = [];
  let x = 0;
  for (const [a, b] of blocked) {
    if (a > x) free.push([x, Math.min(a, length)]);
    x = Math.max(x, b);
    if (x >= length) break;
  }
  if (x < length) free.push([x, length]);
  return free.filter(([a, b]) => b - a >= 2);
}
