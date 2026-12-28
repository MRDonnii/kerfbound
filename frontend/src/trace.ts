// Sporing af et gråtonebillede til lukkede konturer (marching squares). Ingen DOM: skærmen leverer pixlerne.
import type { PathShape, Point } from './types';
import { uid } from './geometry/shapes';

/** Længste side, der spores i. Større billeder skaleres ned, før pixlerne hentes. */
export const TRACE_MAX_PX = 3000;
/** Flere kantstykker end dette er støj, ikke et motiv. */
const MAX_EDGES = 2_000_000;

export function traceSize(width: number, height: number, max = TRACE_MAX_PX): { width: number; height: number } {
  const f = Math.min(1, max / Math.max(1, width, height));
  return { width: Math.max(1, Math.round(width * f)), height: Math.max(1, Math.round(height * f)) };
}

export interface PixelBuffer {
  /** RGBA (som ImageData.data) eller en gråtone pr. pixel. */
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

export interface TraceOptions {
  threshold: number; // 0..255; mørkere end det regnes som motiv
  invert: boolean;
  /** Tilladt afvigelse i mm ved forenkling. */
  smoothness: number;
  /** Mindre pletter og huller udelades. */
  minAreaMm2?: number;
}

/** Gråtoner lagt på hvid baggrund, så gennemsigtigt ikke bliver sort. */
export function toGray(buf: PixelBuffer): Uint8Array {
  const n = buf.width * buf.height;
  const out = new Uint8Array(n);
  if (buf.data.length === n) {
    out.set(buf.data);
    return out;
  }
  for (let i = 0; i < n; i++) {
    const a = buf.data[i * 4 + 3] / 255;
    const lum = 0.299 * buf.data[i * 4] + 0.587 * buf.data[i * 4 + 1] + 0.114 * buf.data[i * 4 + 2];
    out[i] = Math.round(lum * a + 255 * (1 - a));
  }
  return out;
}

/**
 * Konturer i pixelkoordinater (0..width, 0..height). Motivet ligger på højre hånd, så yderkanter går med uret
 * og huller mod uret på skærmen. En kant uden om billedet lukker motiver, der når helt ud.
 */
function marchingSquares(gray: Uint8Array, w: number, h: number, threshold: number, invert: boolean): Point[][] {
  // Positiv værdi = motiv.
  const level = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= w || y >= h) return -128;
    const g = gray[y * w + x];
    return invert ? g - threshold - 0.5 : threshold - g - 0.5;
  };
  const columns = w + 3;
  // Hver gitterkant har et nummer: vandrette er lige, lodrette ulige.
  const edge = (x: number, y: number, vertical: number) => ((y + 1) * columns + (x + 1)) * 2 + vertical;
  const next = new Map<number, number>();

  for (let y = -1; y < h; y++) {
    for (let x = -1; x < w; x++) {
      const tl = level(x, y), tr = level(x + 1, y), br = level(x + 1, y + 1), bl = level(x, y + 1);
      const code = (tl > 0 ? 8 : 0) | (tr > 0 ? 4 : 0) | (br > 0 ? 2 : 0) | (bl > 0 ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const T = edge(x, y, 0), B = edge(x, y + 1, 0), L = edge(x, y, 1), R = edge(x + 1, y, 1);
      if (next.size > MAX_EDGES) throw new Error('Billedet har for mange detaljer til at blive sporet. Flyt tærsklen, eller brug et enklere billede.');
      const go = (from: number, to: number) => next.set(from, to);
      switch (code) {
        case 1: go(L, B); break;
        case 2: go(B, R); break;
        case 3: go(L, R); break;
        case 4: go(R, T); break;
        case 6: go(B, T); break;
        case 7: go(L, T); break;
        case 8: go(T, L); break;
        case 9: go(T, B); break;
        case 11: go(T, R); break;
        case 12: go(R, L); break;
        case 13: go(R, B); break;
        case 14: go(B, L); break;
        case 5:
          if (tl + tr + br + bl > 0) { go(L, T); go(R, B); } else { go(R, T); go(L, B); }
          break;
        case 10:
          if (tl + tr + br + bl > 0) { go(T, R); go(B, L); } else { go(T, L); go(B, R); }
          break;
      }
    }
  }

  const point = (id: number): Point => {
    const vertical = id & 1;
    const cell = (id - vertical) / 2;
    const x = (cell % columns) - 1, y = Math.floor(cell / columns) - 1;
    const a = level(x, y), b = vertical ? level(x, y + 1) : level(x + 1, y);
    const t = a / (a - b);
    const clampTo = (v: number, max: number) => Math.max(0, Math.min(max, v));
    return { x: clampTo(x + 0.5 + (vertical ? 0 : t), w), y: clampTo(y + 0.5 + (vertical ? t : 0), h) };
  };

  const contours: Point[][] = [];
  for (const start of next.keys()) {
    const loop: Point[] = [];
    let id: number | undefined = start;
    while (id !== undefined && next.has(id)) {
      loop.push(point(id));
      const to: number = next.get(id)!;
      next.delete(id);
      id = to;
    }
    if (loop.length >= 3) contours.push(loop);
  }
  return contours;
}

export function contourArea(points: Point[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Glatter pixeltrin ud, men lader hjørner stå skarpt. */
function smooth(points: Point[]): { points: Point[]; corners: Uint8Array } {
  const n = points.length;
  const corners = new Uint8Array(n);
  const k = 6;
  if (n < 4 * k) return { points, corners };
  const at = (i: number) => points[((i % n) + n) % n];
  const turn = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = at(i - k), p = points[i], b = at(i + k);
    let d = Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(p.y - a.y, p.x - a.x);
    d = Math.atan2(Math.sin(d), Math.cos(d));
    turn[i] = Math.abs(d);
  }
  for (let i = 0; i < n; i++) {
    if (turn[i] < Math.PI / 3.6) continue;
    let top = true;
    for (let j = 1; j <= k && top; j++) top = turn[i] >= turn[(i + j) % n] && turn[i] > turn[(i - j + n) % n];
    if (top) corners[i] = 1;
  }
  let cur = points;
  for (let pass = 0; pass < 4; pass++) {
    cur = cur.map((p, i) => {
      if (corners[i]) return p;
      const a = cur[(i - 1 + n) % n], b = cur[(i + 1) % n];
      return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
    });
  }
  // Selve hjørnet lægges, hvor de to lige sider mødes.
  for (let i = 0; i < n; i++) {
    if (!corners[i]) continue;
    const a = at(i - k - 2), b = at(i - 2), c = at(i + 2), d = at(i + k + 2);
    const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
    const det = rx * sy - ry * sx;
    if (Math.abs(det) < 1e-6) continue;
    const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / det;
    const hit = { x: a.x + rx * t, y: a.y + ry * t };
    if (Math.hypot(hit.x - points[i].x, hit.y - points[i].y) > 1.6) continue;
    cur[i] = hit;
    // Nabopunkterne er fasen over hjørnet; de ligger nu uden for siderne.
    for (const j of [i - 1, i + 1]) {
      const m = ((j % n) + n) % n;
      if (!corners[m]) cur[m] = hit;
    }
  }
  return { points: cur, corners };
}

/** Douglas-Peucker uden rekursion; hjørnerne er faste. */
function simplify(points: Point[], corners: Uint8Array, eps: number): Point[] {
  const n = points.length;
  const fixed = [...points.keys()].filter((i) => corners[i]);
  if (fixed.length < 2) {
    const a = fixed[0] ?? 0;
    let far = a, best = -1;
    for (let i = 0; i < n; i++) {
      const d = (points[i].x - points[a].x) ** 2 + (points[i].y - points[a].y) ** 2;
      if (d > best) { best = d; far = i; }
    }
    fixed.splice(0, fixed.length, ...[a, far].sort((p, q) => p - q));
  }
  const keep = new Uint8Array(n);
  const stack: [number, number][] = fixed.map((a, i) => [a, i + 1 < fixed.length ? fixed[i + 1] : fixed[0] + n]);
  while (stack.length) {
    const [from, to] = stack.pop()!;
    keep[from % n] = 1;
    const a = points[from % n], b = points[to % n];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    let worst = eps, at = -1;
    for (let i = from + 1; i < to; i++) {
      const p = points[i % n];
      const d = len < 1e-9 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * (p.x - a.x) - dx * (p.y - a.y)) / len;
      if (d > worst) { worst = d; at = i; }
    }
    if (at >= 0) stack.push([from, at], [at, to]);
  }
  return points.filter((_, i) => keep[i]);
}

/** Konturer i mm, når billedet dækker rect på tegnefladen. Huller er egne konturer. */
export function traceBitmap(buf: PixelBuffer, rect: { x: number; y: number; width: number; height: number }, opts: TraceOptions): Point[][] {
  const { width: w, height: h } = buf;
  if (w < 1 || h < 1) return [];
  const sx = rect.width / w, sy = rect.height / h;
  const pixel = Math.sqrt(Math.abs(sx * sy));
  const minArea = Math.max(4, (opts.minAreaMm2 ?? 0.3) / (pixel * pixel));
  const eps = Math.max(0.6, opts.smoothness / pixel);
  const out: Point[][] = [];
  for (const raw of marchingSquares(toGray(buf), w, h, opts.threshold, opts.invert)) {
    if (Math.abs(contourArea(raw)) < minArea) continue;
    const s = smooth(raw);
    const pts = simplify(s.points, s.corners, eps).filter((p, i, a) => {
      const q = a[(i + 1) % a.length];
      return Math.hypot(p.x - q.x, p.y - q.y) > 1e-6;
    });
    if (pts.length >= 3) out.push(pts.map((p) => ({ x: rect.x + p.x * sx, y: rect.y + p.y * sy })));
  }
  return out;
}

/** Konturerne samles i én gruppe, så ringe og bogstaver beholder deres huller (lige/ulige-reglen). */
export function tracedShapes(contours: Point[][], layerId: number, name: string): PathShape[] {
  const groupId = contours.length > 1 ? uid() : undefined;
  return contours.map((points, i) => ({
    id: uid(), name: `${name} · Kontur ${i + 1}`, kind: 'path', layerId, rotation: 0, points, closed: true,
    ...(groupId ? { groupId } : {}),
  }));
}
