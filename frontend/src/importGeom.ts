// Fælles geometri og hjælpere for filimporten. Alle mål i mm med y nedad.
import type { CadShape, EllipseShape, ImageShape, LayerConfig, PathShape, Point, RectShape } from './types';
import { uid } from './geometry/shapes';

/** Forståelig fejl til brugeren; alt andet er en uventet fejl i en beskadiget fil. */
export class ImportError extends Error {}

export interface ParseCtx {
  layers: Record<number, LayerConfig>;
  activeLayerId: number;
  bedWidth: number;
  bedHeight: number;
}

export interface ParsedFile {
  shapes: CadShape[];
  layerPatches?: Record<number, Partial<LayerConfig>>;
  messages: string[];
  /** bed: koordinaterne er bordets (bevares, hvis de er på bordet). exact: Kerfbounds egen eksport. */
  position: 'free' | 'bed' | 'exact';
}

export const MAX_SHAPES = 20000;
export const MAX_POINTS = 1_500_000;
/** Størst tilladte afvigelse, når kurver deles op. */
export const TOL = 0.015;

export class Budget {
  private points = 0;
  private items = 0;
  add(points: number) {
    this.points += points;
    this.items += 1;
    if (this.items > MAX_SHAPES || this.points > MAX_POINTS) {
      throw new ImportError(`Filen er for stor: over ${MAX_SHAPES} figurer eller ${MAX_POINTS} punkter. Del den op, eller forenkl tegningen.`);
    }
  }
}

// --- Matricer: x' = a*x + c*y + e, y' = b*x + d*y + f ---
export type Mat = [number, number, number, number, number, number];
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
export const translate = (x: number, y: number): Mat => [1, 0, 0, 1, x, y];
export const scale = (x: number, y = x): Mat => [x, 0, 0, y, 0, 0];
export function rotate(deg: number): Mat {
  const r = (deg * Math.PI) / 180;
  return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
}
export const apply = (m: Mat, x: number, y: number): Point => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

function singular(a: number, b: number, c: number, d: number): { s1: number; s2: number; phi: number } {
  const e = (a + d) / 2, f = (a - d) / 2, g = (b + c) / 2, h = (b - c) / 2;
  const q = Math.hypot(e, h), r = Math.hypot(f, g);
  return { s1: q + r, s2: Math.abs(q - r), phi: r < 1e-9 * q ? 0 : (Math.atan2(g, f) + Math.atan2(h, e)) / 2 };
}

/** Rektangler og ellipser ser ens ud efter 180 grader, så vinklen holdes i (-90; 90]. */
function halfTurn(deg: number): number {
  let d = ((deg % 180) + 180) % 180;
  if (d > 90) d -= 180;
  return Math.abs(d) < 1e-7 ? 0 : d;
}

// --- Kurver ---
function segDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Tilføjer kurvens punkter efter p0 til out. Kontrolpunkterne skal allerede være i mm. */
export function flattenCubic(p0: Point, p1: Point, p2: Point, p3: Point, out: Point[], depth = 0): void {
  if (depth >= 18 || Math.max(segDistance(p1, p0, p3), segDistance(p2, p0, p3)) <= (TOL * 4) / 3) {
    out.push(p3);
    return;
  }
  const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const a = mid(p0, p1), b = mid(p1, p2), c = mid(p2, p3);
  const d = mid(a, b), e = mid(b, c), m = mid(d, e);
  flattenCubic(p0, a, d, m, out, depth + 1);
  flattenCubic(m, e, c, p3, out, depth + 1);
}

/** Ellipsebue i lokale koordinater, lagt gennem m. Punkterne efter startpunktet føjes til out. */
export function arcPoints(m: Mat, cx: number, cy: number, rx: number, ry: number, phi: number, start: number, sweep: number, out: Point[]): void {
  const cp = Math.cos(phi), sp = Math.sin(phi);
  const local: Mat = mul(m, [cp * rx, sp * rx, -sp * ry, cp * ry, cx, cy]);
  const r = singular(local[0], local[1], local[2], local[3]).s1;
  const step = r > TOL ? 2 * Math.acos(1 - TOL / r) : Math.PI / 2;
  const n = Math.min(20000, Math.max(1, Math.ceil(Math.abs(sweep) / step)));
  for (let i = 1; i <= n; i++) {
    const a = start + (sweep * i) / n;
    out.push(apply(local, Math.cos(a), Math.sin(a)));
  }
}

// --- Figurer ---
export function pathShape(points: Point[], closed: boolean, layerId: number, name: string): PathShape | null {
  const pts: Point[] = [];
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-4) pts.push(p);
  }
  const ends = pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <= 0.01;
  if (ends) pts.pop();
  if (pts.length < 2) return null;
  return { id: uid(), name, kind: 'path', layerId, rotation: 0, points: pts, closed: ends || (closed && pts.length > 2) };
}

export function ellipseShape(m: Mat, cx: number, cy: number, rx: number, ry: number, layerId: number, name: string): EllipseShape | null {
  const c = apply(m, cx, cy);
  const s = singular(m[0] * rx, m[1] * rx, m[2] * ry, m[3] * ry);
  if (!(s.s2 > 1e-4) || !Number.isFinite(s.s1 + c.x + c.y)) return null;
  let a = s.s1, b = s.s2;
  let rotation = Math.abs(a - b) < 1e-6 ? 0 : halfTurn((s.phi * 180) / Math.PI);
  if (Math.abs(Math.abs(rotation) - 90) < 1e-7) {
    [a, b] = [b, a];
    rotation = 0;
  }
  return { id: uid(), name, kind: 'ellipse', layerId, rotation, cx: c.x, cy: c.y, rx: a, ry: b };
}

/** Et rektangel forbliver et rektangel, medmindre det er skævvredet eller har ovale hjørner. */
export function rectShape(m: Mat, x: number, y: number, w: number, h: number, rx: number, ry: number, layerId: number, name: string): RectShape | PathShape | null {
  if (!(w > 0 && h > 0)) return null;
  rx = Math.max(0, Math.min(rx, w / 2));
  ry = Math.max(0, Math.min(ry, h / 2));
  const su = Math.hypot(m[0], m[1]), sv = Math.hypot(m[2], m[3]);
  const skewed = Math.abs(m[0] * m[2] + m[1] * m[3]) > 1e-6 * su * sv;
  const round = rx > 0 && ry > 0;
  if (!skewed && (!round || Math.abs(rx * su - ry * sv) < 0.01)) {
    const c = apply(m, x + w / 2, y + h / 2);
    let width = w * su, height = h * sv;
    let rotation = halfTurn((Math.atan2(m[1], m[0]) * 180) / Math.PI);
    if (Math.abs(Math.abs(rotation) - 90) < 1e-7) {
      [width, height] = [height, width];
      rotation = 0;
    }
    if (!(width > 1e-4 && height > 1e-4) || !Number.isFinite(c.x + c.y + width + height)) return null;
    return { id: uid(), name, kind: 'rect', layerId, rotation, x: c.x - width / 2, y: c.y - height / 2, width, height, cornerRadius: round ? rx * su : 0 };
  }
  if (!round) return pathShape([apply(m, x, y), apply(m, x + w, y), apply(m, x + w, y + h), apply(m, x, y + h)], true, layerId, name);
  const pts: Point[] = [apply(m, x + rx, y)];
  const corner = (cx: number, cy: number, start: number) => {
    pts.push(apply(m, cx + Math.cos(start) * rx, cy + Math.sin(start) * ry));
    arcPoints(m, cx, cy, rx, ry, 0, start, Math.PI / 2, pts);
  };
  corner(x + w - rx, y + ry, -Math.PI / 2);
  corner(x + w - rx, y + h - ry, 0);
  corner(x + rx, y + h - ry, Math.PI / 2);
  corner(x + rx, y + ry, Math.PI);
  return pathShape(pts, true, layerId, name);
}

// --- Billeder ---
export function base64Encode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64Decode(text: string): Uint8Array {
  const bin = atob(text.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Type og pixelmål aflæst af filens begyndelse; null for ukendte formater. */
export function imageInfo(b: Uint8Array): { mime: string; width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ascii = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  const out = (mime: string, width: number, height: number) => (width > 0 && height > 0 ? { mime, width, height } : null);
  if (b.length > 24 && b[0] === 0x89 && ascii(1, 3) === 'PNG') return out('image/png', v.getUint32(16), v.getUint32(20));
  if (b.length > 10 && ascii(0, 4) === 'GIF8') return out('image/gif', v.getUint16(6, true), v.getUint16(8, true));
  if (b.length > 26 && ascii(0, 2) === 'BM') return out('image/bmp', Math.abs(v.getInt32(18, true)), Math.abs(v.getInt32(22, true)));
  if (b.length > 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    const kind = ascii(12, 4);
    if (kind === 'VP8X') return out('image/webp', 1 + (v.getUint32(24, true) & 0xffffff), 1 + (v.getUint32(27, true) & 0xffffff));
    if (kind === 'VP8 ') return out('image/webp', v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
    if (kind === 'VP8L') {
      const n = v.getUint32(21, true);
      return out('image/webp', 1 + (n & 0x3fff), 1 + ((n >> 14) & 0x3fff));
    }
    return null;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2;
    let turned = false;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1];
      if (marker === 0xff) {
        at++;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = v.getUint16(at + 5), w = v.getUint16(at + 7);
        return out('image/jpeg', turned ? h : w, turned ? w : h);
      }
      if (marker === 0xe1 && ascii(at + 4, 4) === 'Exif') turned = exifOrientation(v, at + 10) >= 5;
      at += 2 + v.getUint16(at + 2);
    }
  }
  return null;
}

function exifOrientation(v: DataView, tiff: number): number {
  try {
    const little = v.getUint16(tiff) === 0x4949;
    const ifd = tiff + v.getUint32(tiff + 4, little);
    const n = v.getUint16(ifd, little);
    for (let i = 0; i < n; i++) {
      const at = ifd + 2 + i * 12;
      if (v.getUint16(at, little) === 0x0112) return v.getUint16(at + 8, little);
    }
  } catch {
    return 1;
  }
  return 1;
}

export const IMAGE_DEFAULTS = { dither: 'jarvis' as const, dpi: 200, contrast: 0, brightness: 0, gamma: 1, invert: false, threshold: 128 };

/** Billede med lokale mål (x, y, w, h) lagt gennem m. Skævvridning kan et billedobjekt ikke vise. */
export function imageShape(
  dataUrl: string, natural: { width: number; height: number }, m: Mat,
  x: number, y: number, w: number, h: number, layerId: number, name: string,
): ImageShape | null {
  const width = w * Math.hypot(m[0], m[1]);
  const height = h * Math.hypot(m[2], m[3]);
  const c = apply(m, x + w / 2, y + h / 2);
  if (!(width > 0.01 && height > 0.01) || !Number.isFinite(c.x + c.y + width + height)) return null;
  let rotation = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
  if (Math.abs(rotation) < 1e-7) rotation = 0;
  return {
    ...IMAGE_DEFAULTS, id: uid(), name, kind: 'image', layerId, rotation,
    x: c.x - width / 2, y: c.y - height / 2, width, height, dataUrl,
    naturalWidth: natural.width, naturalHeight: natural.height,
    ...(m[0] * m[3] - m[1] * m[2] < 0 ? { flipY: true } : {}),
  };
}

// --- Farver ---
export type Rgb = [number, number, number];

const NAMES: Record<string, string> = {
  black: '000000', white: 'ffffff', red: 'ff0000', lime: '00ff00', green: '008000', blue: '0000ff',
  yellow: 'ffff00', cyan: '00ffff', aqua: '00ffff', magenta: 'ff00ff', fuchsia: 'ff00ff', orange: 'ffa500',
  purple: '800080', gray: '808080', grey: '808080', silver: 'c0c0c0', maroon: '800000', navy: '000080',
  olive: '808000', teal: '008080', pink: 'ffc0cb', brown: 'a52a2a', gold: 'ffd700', violet: 'ee82ee',
  darkred: '8b0000', darkgreen: '006400', darkblue: '00008b', lightblue: 'add8e6', lightgreen: '90ee90',
  darkgray: 'a9a9a9', lightgray: 'd3d3d3',
};

export function parseColor(value: string): Rgb | null {
  let s = value.trim().toLowerCase();
  if (Object.hasOwn(NAMES, s)) s = '#' + NAMES[s];
  const hex = s.match(/^#([0-9a-f]{3,8})/);
  if (hex) {
    let h = hex[1];
    if (h.length < 6) h = h.slice(0, 3).split('').map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const fn = s.match(/^rgba?\(([^)]*)\)/);
  if (fn) {
    const p = fn[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map((n) => (n.endsWith('%') ? parseFloat(n) * 2.55 : parseFloat(n)));
    if (p.length === 3 && p.every(Number.isFinite)) return p.map((n) => Math.max(0, Math.min(255, Math.round(n)))) as Rgb;
  }
  return null;
}

/** De rene grundfarver, som tegneprogrammer bruger, lagt på de lag, de svarer til. */
const ANCHORS: [number, string][] = [
  [0, '000000'], [0, 'ffffff'], [1, '0000ff'], [2, 'ff0000'], [3, '00ff00'], [3, '008000'], [3, '00e000'],
  [4, 'ffff00'], [5, 'ff8000'], [5, 'ffa500'], [6, '00ffff'], [7, 'ff00ff'], [8, '800080'],
];

export function layerForColor(rgb: Rgb, layers: Record<number, LayerConfig>): number {
  const candidates: [number, Rgb][] = ANCHORS.map(([id, hex]) => [id, parseColor('#' + hex)!]);
  for (const layer of Object.values(layers)) {
    const c = !layer.isTool && layer.id < 30 ? parseColor(layer.color) : null;
    if (c) candidates.unshift([layer.id, c]);
  }
  let best = 0, bestD = Infinity;
  for (const [id, c] of candidates) {
    const rm = (rgb[0] + c[0]) / 2;
    const dr = rgb[0] - c[0], dg = rgb[1] - c[1], db = rgb[2] - c[2];
    const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
    if (d < bestD) {
      best = id;
      bestD = d;
    }
  }
  return best;
}

/** Lagnavne som C02, T1 og Kerfbounds tidligere L2. */
export function layerFromName(name: string, layers: Record<number, LayerConfig>): number | null {
  const m = name.trim().match(/^(?:C(\d{2})|T([12])|L(\d{1,2}))(?![A-Za-z0-9])/i);
  if (m) {
    const id = m[2] ? 29 + Number(m[2]) : Number(m[1] ?? m[3]);
    if (id <= 31 && (m[2] || id < 30 || m[3])) return id;
  }
  const hit = Object.values(layers).find((l) => l.name.toLowerCase() === name.trim().toLowerCase());
  return hit ? hit.id : null;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const danish = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',');
