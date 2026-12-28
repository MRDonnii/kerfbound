// Laserjobbet: det, forhåndsvisningen viser (segments), er præcis det, G-koden sender.
import { Bounds, CadShape, ImageShape, LaserJobOptions, LayerConfig, LayerMode, OriginAnchor, Point, StartFrom, JobOriginMode, TextShape } from '../types';
import { shapeToPolylines } from './shapes';
import {
  boundsOf, cleanContour, contains, Contour, insetRings, measure, offsetClosed, pathLength, reachesInside, Ringed, scanFill, unionRects,
} from './camGeometry';
import { ditherImage, PixelBuffer, placeImage } from '../imaging';
import { getTextOutline } from '../textOutline';

export interface LaserCamOptions extends LaserJobOptions {
  /** De valgte figurer; bruges, når cutSelectedOnly er slået til. */
  selectedIds?: string[];
  /** Kendt nulpunkt (user-origin) eller hovedposition (current) i bordets mm, y opad. */
  originPosition?: Point;
  accelX?: number; // mm/s², GRBL $120
  accelY?: number; // mm/s², GRBL $121
  rapidMmMin?: number; // GRBL $110
}

/** Alle bevægelser i rækkefølge. Koordinater er tegnefladens mm (y nedad). */
export interface LaserSegments {
  count: number;
  xy: Float32Array; // x1, y1, x2, y2 pr. bevægelse
  power: Float32Array; // effekt i %, 0 = strålen er slukket
  speed: Float32Array; // mm/min
  op: Uint16Array; // indeks i ops
}

export interface LaserOp {
  layerId: number;
  code: string;
  color: string;
  mode: LayerMode;
  speed: number;
  power: number;
}

export interface LaserJobResult {
  /** Tom, når jobbet ikke må sendes (blocked). */
  gcode: string;
  segments: LaserSegments;
  ops: LaserOp[];
  /** Det brændte områdes mål på tegnefladen (uden tilløb). */
  bounds: Bounds | null;
  /** Punktet på tegnefladen, der er (0,0) i G-koden. */
  origin: Point;
  estimatedSeconds: number;
  cutDistanceMm: number;
  travelDistanceMm: number;
  maxPowerPct: number;
  usesAir: boolean;
  warnings: string[];
  blocked: boolean;
}

export interface LaserFrameResult {
  gcode: string;
  bounds: Bounds | null;
  warnings: string[];
  blocked: boolean;
}

const RAPID = 6000;
const ACCEL = 500;
const MAX_GCODE_BYTES = 60e6;

export const jobOrigin = (startFrom: StartFrom): JobOriginMode =>
  startFrom === 'absolute' ? 'machine' : startFrom === 'current' ? 'current' : 'work';

export function getOriginPoint(bounds: Bounds, anchor: OriginAnchor): Point {
  const x =
    anchor.endsWith('l') ? bounds.minX : anchor.endsWith('c') ? bounds.minX + bounds.width / 2 : bounds.maxX;
  const y =
    anchor.startsWith('t') ? bounds.minY : anchor.startsWith('m') ? bounds.minY + bounds.height / 2 : bounds.maxY;
  return { x, y };
}

/** Punktafstand på et billede: langs linjen efter billedets DPI, mellem linjerne efter laget. */
export function imageSteps(shape: ImageShape, layer: { lineInterval: number }): { x: number; y: number } {
  return {
    x: 25.4 / Math.max(50, Math.min(508, shape.dpi || 200)),
    y: Math.max(0.05, layer.lineInterval || 0.15),
  };
}

const mm = (n: number) => (Math.round(n * 10) / 10).toString().replace('.', ',');
const fmt = (n: number) => {
  const s = n.toFixed(3);
  return s === '-0.000' ? '0.000' : s;
};

interface Item extends Ringed {
  src: string; // figurens id, så samme figurs fyld og snit kan kendes
}

interface Op {
  info: LaserOp;
  layer: LayerConfig;
  mode: Exclude<LayerMode, 'image'>;
  items: Item[];
  cut: Map<Item, Contour>; // streg-konturer efter kerf
  images: ImageShape[];
}

interface Prepared {
  ops: Op[];
  bounds: Bounds | null;
  origin: Point;
  /** Maskinkoordinater i bordet = G-kode + shift (kun når bordets plads er kendt). */
  shift: Point | null;
  toGcode: (p: Point) => Point;
  warnings: string[];
  blocked: boolean;
}

const rectContour = (s: ImageShape) => shapeToPolylines(s)[0].points;

/** Operationer for et lag: selve laget og derefter dets ekstra trin. */
const layerOps = (layer: LayerConfig): LayerConfig[] => [
  layer,
  ...(layer.subLayers ?? []).map(({ id: _id, ...sub }) => ({ ...layer, ...sub })),
];

/** Lag, hvor en streg skærer igennem (bestemmer, hvad der er hul og yderkant). */
const isCuttingLayer = (l: LayerConfig) =>
  layerOps(l).some((o) => o.mode === 'line' && (o.kerf !== 0 || o.tabsEnabled || o.airAssist));

function prepare(shapes: CadShape[], layers: Record<number, LayerConfig>, options: LaserCamOptions): Prepared {
  const warnings: string[] = [];
  let blocked = false;
  const block = (message: string) => {
    warnings.push(message);
    blocked = true;
  };

  let chosen = shapes.filter((s) => !s.hidden);
  if (options.cutSelectedOnly) {
    const ids = new Set(options.selectedIds);
    chosen = chosen.filter((s) => ids.has(s.id));
    if (!ids.size) block('Intet er valgt. Vælg figurer, eller slå »Kør kun valgte« fra.');
  }
  const off = chosen.filter((s) => layers[s.layerId] && !layers[s.layerId].isTool && !layers[s.layerId].output);
  if (off.length) warnings.push(`${off.length} figur(er) ligger på lag, der er slået fra, og kommer ikke med.`);
  const included = chosen.filter((s) => {
    const l = layers[s.layerId];
    return l && l.output && !l.isTool;
  });

  // Konturer pr. lag. QR-kodens felter smeltes sammen, så fælles kanter ikke skæres to gange.
  const byLayer = new Map<number, { items: Item[]; images: ImageShape[] }>();
  const bucket = (id: number) => byLayer.get(id) ?? byLayer.set(id, { items: [], images: [] }).get(id)!;
  const qr = new Map<string, { layerId: number; src: string; rects: Bounds[] }>();
  for (const shape of included) {
    const layer = layers[shape.layerId];
    if (shape.kind === 'image') {
      if (layerOps(layer).some((o) => o.mode === 'image' || o.mode === 'fill')) bucket(shape.layerId).images.push(shape);
      else warnings.push(`Billedet »${shape.name}« ligger på et skærelag og er ikke med. Flyt det til laget til billeder.`);
      continue;
    }
    if (shape.kind === 'text' && shape.text.trim()) checkText(shape, warnings, block);
    if (shape.kind === 'rect' && shape.name === 'QR-kode' && shape.groupId && !shape.rotation && !shape.cornerRadius) {
      const key = `${shape.layerId}|${shape.groupId}`;
      const group = qr.get(key) ?? qr.set(key, { layerId: shape.layerId, src: shape.groupId, rects: [] }).get(key)!;
      group.rects.push(boundsOf(shapeToPolylines(shape)[0].points));
      continue;
    }
    for (const poly of shapeToPolylines(shape)) {
      const c = cleanContour(poly.points, poly.closed);
      if (c) bucket(shape.layerId).items.push({ ...measure(c), src: shape.id });
    }
  }
  for (const group of qr.values()) {
    for (const c of unionRects(group.rects)) bucket(group.layerId).items.push({ ...measure(c), src: group.src });
  }

  const containers: { layerId: number; item: Item }[] = [];
  for (const [layerId, b] of byLayer) {
    if (layerOps(layers[layerId]).some((o) => o.mode === 'line')) {
      for (const item of b.items) if (item.closed) containers.push({ layerId, item });
    }
  }

  const order = [...byLayer.keys()].sort((a, b) => (layers[a].order ?? a) - (layers[b].order ?? b) || a - b);
  const ops: Op[] = [];
  const points: Point[] = [];
  let kerfSkipped = 0;
  for (const layerId of order) {
    const { items, images } = byLayer.get(layerId)!;
    for (const layer of layerOps(layers[layerId])) {
      const vectorsOnImageLayer = layer.mode === 'image' && items.length > 0;
      if (vectorsOnImageLayer) warnings.push(`Figurer på billedlaget ${layer.code} graveres som fyld.`);
      const mode = layer.mode === 'image' ? 'fill' : layer.mode;
      const opImages = layer.mode === 'image' || layer.mode === 'fill' ? images : [];
      if (!items.length && !opImages.length) continue;
      if (layer.power <= 0) warnings.push(`Laget ${layer.code} har 0 % effekt og brænder ikke noget.`);
      const cut = new Map<Item, Contour>();
      if (mode === 'line') {
        for (const item of items) {
          let path: Contour = item;
          if (layer.kerf && item.closed) {
            const depth = containers.filter(
              (c) => (c.layerId === layerId || isCuttingLayer(layers[c.layerId])) && contains(c.item, item)
            ).length;
            const moved = offsetClosed(item.pts, depth % 2 ? -layer.kerf : layer.kerf);
            if (moved) path = { pts: moved, closed: true };
            else kerfSkipped++;
          }
          cut.set(item, path);
        }
      }
      const info = { layerId, code: layer.code, color: layer.color, mode: layer.mode, speed: Math.max(10, layer.speed), power: Math.max(0, Math.min(100, layer.power)) };
      ops.push({ info, layer, mode, items, cut, images: opImages });
      for (const item of items) for (const p of (cut.get(item) ?? item).pts) points.push(p);
      for (const image of opImages) points.push(...rectContour(image));
    }
  }
  if (kerfSkipped) warnings.push(`${kerfSkipped} figur(er) er smallere end kerf-værdien og skæres uden kerf.`);

  const bounds = points.length ? boundsOf(points) : null;
  if (!bounds && !blocked) block('Der er intet at skære. Tjek, at figurerne ligger på et lag, der skæres.');
  if (!(options.maxS > 0)) block('Laserens højeste effektværdi kendes ikke. Læs laserens opsætning, og prøv igen.');

  const absolute = options.startFrom === 'absolute';
  const origin = absolute || !bounds ? { x: 0, y: options.bedHeight } : getOriginPoint(bounds, options.originAnchor);
  const toGcode = (p: Point) => ({ x: p.x - origin.x, y: origin.y - p.y });
  const shift = absolute ? { x: 0, y: 0 } : options.originPosition ?? null;
  if (bounds && shift) {
    const min = toGcode({ x: bounds.minX, y: bounds.maxY });
    const max = toGcode({ x: bounds.maxX, y: bounds.minY });
    const outside = [
      [-(min.x + shift.x), 'til venstre'],
      [max.x + shift.x - options.bedWidth, 'til højre'],
      [-(min.y + shift.y), 'for neden'],
      [max.y + shift.y - options.bedHeight, 'for oven'],
    ].filter(([over]) => (over as number) > 0.001);
    if (outside.length) {
      block(`Jobbet går uden for bordet: ${outside.map(([over, side]) => `${mm(over as number)} mm ${side}`).join(', ')}. Flyt eller formindsk figurerne.`);
    }
  }
  return { ops, bounds, origin, shift, toGcode, warnings, blocked };
}

function checkText(shape: TextShape, warnings: string[], block: (m: string) => void) {
  const outline = getTextOutline(shape);
  if (!outline?.contours.length) {
    block(`Teksten »${shape.text}« kunne ikke laves til bogstaver. Vælg en anden skrift, og prøv igen.`);
  } else if (outline.missing.length) {
    warnings.push(`Skriften mangler tegnene ${outline.missing.join(' ')} i »${shape.text}«. De bliver ikke skåret.`);
  }
}

class Emitter {
  lines: string[] = [];
  cur: Point;
  op = 0;
  count = 0;
  xy = new Float32Array(4096);
  power = new Float32Array(1024);
  speed = new Float32Array(1024);
  opIndex = new Uint16Array(1024);
  stops = new Set<number>(); // bevægelser, der begynder efter et fuldt stop
  cutMm = 0;
  travelMm = 0;
  maxPct = 0;
  bytes = 0;
  private x = '';
  private y = '';
  private f = 0;

  constructor(start: Point, private toGcode: (p: Point) => Point, private maxS: number, private rapid: number) {
    this.cur = start;
  }

  line(text: string) {
    this.lines.push(text);
    this.bytes += text.length + 2;
  }

  /** Én bevægelse til p: ilgang (speed udeladt) eller G1 med S-værdien s. */
  move(p: Point, s = 0, speed?: number) {
    const g = this.toGcode(p);
    const x = fmt(g.x), y = fmt(g.y);
    if (x === this.x && y === this.y) return;
    const rapid = speed === undefined;
    const feed = rapid ? this.rapid : Math.round(speed);
    let text = rapid ? 'G0' : 'G1';
    if (x !== this.x) text += ` X${x}`;
    if (y !== this.y) text += ` Y${y}`;
    this.x = x;
    this.y = y;
    text += ` S${s}`;
    if (!rapid && feed !== this.f) {
      text += ` F${feed}`;
      this.f = feed;
    }
    this.line(text);

    const length = Math.hypot(p.x - this.cur.x, p.y - this.cur.y);
    const pct = (s / this.maxS) * 100;
    if (s > 0) {
      this.cutMm += length;
      this.maxPct = Math.max(this.maxPct, pct);
    } else this.travelMm += length;
    if (this.count === this.power.length) this.grow();
    const i = this.count++;
    this.xy.set([this.cur.x, this.cur.y, p.x, p.y], i * 4);
    this.power[i] = pct;
    this.speed[i] = feed;
    this.opIndex[i] = this.op;
    this.cur = p;
  }

  private grow() {
    const bigger = <T extends Float32Array | Uint16Array>(a: T): T => {
      const b = new (a.constructor as new (n: number) => T)(a.length * 2);
      b.set(a);
      return b;
    };
    this.xy = bigger(this.xy);
    this.power = bigger(this.power);
    this.speed = bigger(this.speed);
    this.opIndex = bigger(this.opIndex);
  }

  segments(): LaserSegments {
    const n = this.count;
    return { count: n, xy: this.xy.slice(0, n * 4), power: this.power.slice(0, n), speed: this.speed.slice(0, n), op: this.opIndex.slice(0, n) };
  }
}

/** Køretid som GRBL: acceleration, hjørnehastigheder og stop ved relæskift. */
function estimateSeconds(seg: LaserSegments, stops: Set<number>, accelX: number, accelY: number): number {
  const n = seg.count;
  const len = new Float64Array(n), acc = new Float64Array(n), ux = new Float64Array(n), uy = new Float64Array(n);
  const entry = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const dx = seg.xy[i * 4 + 2] - seg.xy[i * 4], dy = seg.xy[i * 4 + 3] - seg.xy[i * 4 + 1];
    len[i] = Math.hypot(dx, dy);
    ux[i] = len[i] ? dx / len[i] : 0;
    uy[i] = len[i] ? dy / len[i] : 0;
    acc[i] = Math.min(accelX / Math.abs(ux[i] || 1e-9), accelY / Math.abs(uy[i] || 1e-9));
    if (i === 0 || stops.has(i)) continue;
    const cos = -(ux[i - 1] * ux[i] + uy[i - 1] * uy[i]);
    const top = Math.min(seg.speed[i - 1], seg.speed[i]) / 60;
    if (cos > 0.999999) continue;
    const half = Math.sqrt(0.5 * (1 - cos));
    entry[i] = half > 0.999999 ? top : Math.min(top, Math.sqrt((acc[i] * 0.01 * half) / (1 - half)));
  }
  for (let i = n - 1; i >= 0; i--) entry[i] = Math.min(entry[i], Math.sqrt(entry[i + 1] ** 2 + 2 * acc[i] * len[i]));
  for (let i = 0; i < n; i++) entry[i + 1] = Math.min(entry[i + 1], Math.sqrt(entry[i] ** 2 + 2 * acc[i] * len[i]));
  let t = 0;
  for (let i = 0; i < n; i++) {
    const a = acc[i], v0 = entry[i], v1 = entry[i + 1], top = seg.speed[i] / 60;
    const flat = len[i] - (2 * top * top - v0 * v0 - v1 * v1) / (2 * a);
    if (flat >= 0) t += (2 * top - v0 - v1) / a + flat / top;
    else t += (2 * Math.sqrt((2 * a * len[i] + v0 * v0 + v1 * v1) / 2) - v0 - v1) / a;
  }
  return t;
}

/** Nærmeste kontur, hvor alt indeni allerede er skåret. Kalder `emit` i rækkefølge. */
function insideFirst<T>(
  list: T[],
  path: (t: T) => Contour & { bounds?: Bounds },
  mustPrecede: (a: T, b: T) => boolean,
  cur: () => Point,
  emit: (t: T, start: number) => void
) {
  const waiting = list.map(() => 0);
  const after = list.map(() => [] as number[]);
  list.forEach((b, j) =>
    list.forEach((a, i) => {
      if (i !== j && mustPrecede(a, b)) {
        after[i].push(j);
        waiting[j]++;
      }
    })
  );
  const boxes = list.map((t) => boundsOf(path(t).pts));
  const todo = new Set(list.map((_, i) => i));
  while (todo.size) {
    const pos = cur();
    let best = -1, start = 0, bestD = Infinity;
    for (const i of todo) {
      if (waiting[i] > 0) continue;
      const b = boxes[i];
      if (Math.hypot(Math.max(b.minX - pos.x, 0, pos.x - b.maxX), Math.max(b.minY - pos.y, 0, pos.y - b.maxY)) >= bestD) continue;
      const c = path(list[i]);
      const candidates = c.closed ? c.pts.map((_, k) => k) : [0, c.pts.length - 1];
      for (const k of candidates) {
        const d = Math.hypot(c.pts[k].x - pos.x, c.pts[k].y - pos.y);
        if (d < bestD) {
          bestD = d;
          best = i;
          start = k;
        }
      }
    }
    todo.delete(best);
    for (const j of after[best]) waiting[j]--;
    emit(list[best], start);
  }
}

/** Punkterne i den rækkefølge, konturen køres fra hjørne nr. `start`. */
function walk(c: Contour, start: number): Point[] {
  if (c.closed) return [...c.pts.slice(start), ...c.pts.slice(0, start), c.pts[start]];
  return start === 0 ? c.pts : [...c.pts].reverse();
}

/** Deler en lukket bane i stykker med og uden stråle, så der står broer jævnt fordelt. */
function withTabs(pts: Point[], count: number, size: number): { to: Point; on: boolean }[] {
  const total = pathLength({ pts, closed: false });
  const tabs = Array.from({ length: count }, (_, i) => {
    const mid = ((i + 0.5) * total) / count;
    return [mid - size / 2, mid + size / 2];
  });
  const out: { to: Point; on: boolean }[] = [];
  let done = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (!l) continue;
    const marks = tabs.flat().filter((m) => m > done && m < done + l);
    for (const end of [...marks, done + l]) {
      const t = (end - done) / l;
      const from = out.length ? out[out.length - 1].to : pts[0];
      const to = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const local = (from.x - a.x) * (b.x - a.x) + (from.y - a.y) * (b.y - a.y);
      const mid = done + (Math.max(0, local / l) + t * l) / 2;
      out.push({ to, on: !tabs.some(([s, e]) => mid > s && mid < e) });
    }
    done += l;
  }
  return out;
}

export function generateLaserGcode(
  shapes: CadShape[],
  layers: Record<number, LayerConfig>,
  options: LaserCamOptions,
  images: Record<string, PixelBuffer> = {}
): LaserJobResult {
  const job = prepare(shapes, layers, options);
  const { ops, warnings, shift, toGcode } = job;
  let blocked = job.blocked;
  const maxS = options.maxS > 0 ? options.maxS : 1;
  const rapid = options.rapidMmMin || RAPID;
  const sOf = (pct: number) => Math.round((Math.max(0, Math.min(100, pct)) / 100) * maxS);
  const e = new Emitter(job.origin, toGcode, maxS, rapid);
  const flags = new Set<string>();
  let airOn = false;
  let usesAir = false;
  let smallWithoutTabs = 0;

  e.line('; Kerfbound Studio');
  e.line('G21');
  e.line('G90');
  e.line('M5');
  e.line(options.useM4 ? 'M4 S0' : 'M3 S0');

  const setAir = (on: boolean) => {
    if (on === airOn) return;
    airOn = on;
    usesAir ||= on;
    e.line(on ? 'M8' : 'M9');
    e.stops.add(e.count);
  };
  let current = -1;
  const useOp = (i: number) => {
    if (i === current) return;
    current = i;
    e.op = i;
    const { info, layer } = ops[i];
    setAir(layer.airAssist);
    e.line(`; ${info.code} ${info.mode} ${info.speed} mm/min ${info.power} %`);
    if (layer.zStep && layer.passes > 1) flags.add('Z-trin mellem gennemløb understøttes ikke. Fokus er det samme i alle gennemløb.');
  };

  /** Længste tilløb fra p i retningen dir, der holder sig på bordet. */
  const overscanFrom = (p: Point, dir: Point, want: number): Point => {
    let t = want;
    if (shift) {
      const g = toGcode(p);
      const axes = [
        [g.x + shift.x, dir.x, options.bedWidth],
        [g.y + shift.y, -dir.y, options.bedHeight],
      ];
      for (const [at, v, size] of axes) {
        if (v > 1e-9) t = Math.min(t, (size - at) / v);
        else if (v < -1e-9) t = Math.min(t, -at / v);
      }
      t = Math.max(0, t);
      if (t < want - 0.001) flags.add('Tilløbet er forkortet ved bordets kant. Flyt motivet længere ind, hvis kanten bliver ujævn.');
    }
    return { x: p.x + dir.x * t, y: p.y + dir.y * t };
  };

  /** En rasterlinje: stykkerne a→b med hver sin S-værdi i kørselsretningen, med S0 i tilløb og mellemrum. */
  const scanline = (runs: { a: Point; b: Point; s: number }[], speed: number, overscan: number) => {
    const first = runs[0].a, last = runs[runs.length - 1].b;
    const l = Math.hypot(last.x - first.x, last.y - first.y) || 1;
    const dir = { x: (last.x - first.x) / l, y: (last.y - first.y) / l };
    const back = { x: -dir.x, y: -dir.y };
    e.move(overscanFrom(first, back, overscan));
    for (const run of runs) {
      if (Math.hypot(run.a.x - e.cur.x, run.a.y - e.cur.y) > 2 * overscan + 5) {
        e.move(overscanFrom(e.cur, dir, overscan), 0, speed);
        e.move(overscanFrom(run.a, back, overscan));
      }
      e.move(run.a, 0, speed);
      e.move(run.b, run.s, speed);
    }
    e.move(overscanFrom(last, dir, overscan), 0, speed);
  };

  const cutContour = (op: Op, path: Contour, start: number) => {
    const { layer, info } = op;
    const s = sOf(info.power);
    const pts = walk(path, start);
    let parts = pts.slice(1).map((to) => ({ to, on: true }));
    if (layer.tabsEnabled && layer.tabSize > 0 && path.closed && op.mode === 'line') {
      const length = pathLength(path);
      const min = Math.max(1, Math.round(layer.tabCount ?? 2));
      // Broerne må højst fylde en femtedel af omkredsen.
      const wanted = Math.max(min, Math.floor(length / Math.max(1, layer.tabSpacing)));
      const count = Math.min(wanted, Math.floor(length / (layer.tabSize * 5)));
      if (count >= min) parts = withTabs(pts, count, layer.tabSize);
      else smallWithoutTabs++;
    }
    e.move(pts[0]);
    for (let pass = 0; pass < Math.max(1, layer.passes); pass++) {
      if (!path.closed && pass % 2 === 1) {
        for (let i = parts.length - 1; i >= 0; i--) e.move(i ? parts[i - 1].to : pts[0], s, info.speed);
      } else {
        for (const part of parts) e.move(part.to, part.on ? s : 0, info.speed);
      }
    }
  };

  const raster = (op: Op, image: ImageShape) => {
    const pixels = images[image.id];
    if (!pixels) {
      warnings.push(`Billedet »${image.name}« er ikke indlæst endnu. Prøv igen om et øjeblik.`);
      blocked = true;
      return;
    }
    const { layer, info } = op;
    const step = imageSteps(image, layer);
    const place = placeImage(image, step.x, step.y);
    const overscan = (info.speed / 60) * (layer.overscan / 100);
    const top = sOf(info.power), low = Math.min(top, sOf(layer.minPower));
    const quantum = Math.max(1, Math.round(maxS / 200));
    const levels = new Uint16Array(256);
    for (let d = 3; d < 256; d++) {
      const s = image.dither === 'grayscale' ? low + ((top - low) * d) / 255 : top;
      levels[d] = top ? Math.max(1, Math.min(top, Math.round(s / quantum) * quantum)) : 0;
    }
    let reverse = false;
    ditherImage(image, pixels, place, (row, dark) => {
      if (e.bytes > MAX_GCODE_BYTES) return;
      const y = place.minY + (row + 0.5) * place.stepY;
      const runs: { a: Point; b: Point; s: number }[] = [];
      for (let c = 0; c < place.cols; ) {
        const s = levels[dark[c]];
        let end = c + 1;
        while (end < place.cols && levels[dark[end]] === s) end++;
        if (s) runs.push({ a: { x: place.minX + c * place.stepX, y }, b: { x: place.minX + end * place.stepX, y }, s });
        c = end;
      }
      if (!runs.length) return;
      if (reverse) {
        runs.reverse();
        for (const run of runs) [run.a, run.b] = [run.b, run.a];
      }
      reverse = !reverse;
      scanline(runs, info.speed, overscan);
    });
  };

  const fill = (op: Op) => {
    const { layer, info } = op;
    const s = sOf(info.power);
    const overscan = (info.speed / 60) * (layer.overscan / 100);
    for (let pass = 0; pass < Math.max(1, layer.passes); pass++) {
      let reverse = false;
      scanFill(op.items, Math.max(0.05, layer.lineInterval || 0.15), layer.fillAngle || 0, (spans) => {
        if (e.bytes > MAX_GCODE_BYTES || !s) return;
        const runs = spans.map(([a, b]) => ({ a, b, s }));
        if (reverse) {
          runs.reverse();
          for (const run of runs) [run.a, run.b] = [run.b, run.a];
        }
        reverse = !reverse;
        scanline(runs, info.speed, overscan);
      });
      for (const image of op.images) raster(op, image);
    }
  };

  // En streg, der omslutter noget, som først laves senere, venter til sidst.
  const all = ops.flatMap((op, i) => [
    ...op.items.map((item) => ({ i, item })),
    ...op.images.map((image) => ({ i, item: { ...measure({ pts: rectContour(image), closed: true }), src: image.id } })),
  ]);
  const deferred = new Set<{ i: number; item: Item }>();
  for (const c of all.filter((x) => ops[x.i].mode === 'line' && x.item.closed).sort((a, b) => a.item.area - b.item.area)) {
    const late = all.some(
      (x) => x !== c && (x.i > c.i || deferred.has(x)) && ((x.i > c.i && x.item === c.item) || reachesInside(c.item, x.item))
    );
    if (late) deferred.add(c);
  }
  const before = (a: { i: number; item: Item }, b: { i: number; item: Item }) =>
    b.item.closed &&
    (a.item.closed ? contains(b.item, a.item) : reachesInside(b.item, a.item));

  if (!job.blocked) {
    ops.forEach((op, i) => {
      const lines = all.filter((x) => x.i === i && !deferred.has(x));
      if (op.mode === 'line') {
        const list = lines.filter((x) => op.cut.has(x.item));
        if (!list.length) return;
        useOp(i);
        insideFirst(list, (x) => op.cut.get(x.item)!, before, () => e.cur, (x, start) => cutContour(op, op.cut.get(x.item)!, start));
        return;
      }
      useOp(i);
      if (op.mode === 'fill') fill(op);
      else {
        const closed = op.items.filter((c) => c.closed);
        const rings = [...closed, ...insetRings(closed, Math.max(0.08, op.layer.lineInterval || 0.15))];
        insideFirst(rings, (c) => c, () => false, () => e.cur, (c, start) => cutContour(op, c, start));
      }
      const open = op.items.filter((c) => !c.closed);
      insideFirst(open, (c) => c, () => false, () => e.cur, (c, start) => cutContour(op, c, start));
    });
    insideFirst(
      [...deferred],
      (x) => ops[x.i].cut.get(x.item)!,
      (a, b) => before(a, b) || (a.item === b.item && a.i < b.i),
      () => e.cur,
      (x, start) => {
        useOp(x.i);
        cutContour(ops[x.i], ops[x.i].cut.get(x.item)!, start);
      }
    );
  }

  setAir(false);
  e.line('M5');
  e.stops.add(e.count);
  if (options.returnToOrigin || options.startFrom === 'current') e.move(job.origin);

  if (smallWithoutTabs) flags.add(`${smallWithoutTabs} figur(er) er for små til holdebroer og kan falde ned.`);
  warnings.push(...flags);
  if (e.bytes > MAX_GCODE_BYTES) {
    warnings.push('Jobbet er for stort til at sende. Øg linjeafstanden, sænk billedets DPI, eller gør motivet mindre.');
    blocked = true;
  } else if (!blocked && e.maxPct <= 0) {
    warnings.push('Jobbet brænder ikke noget. Tjek effekten på lagene og billedets indstillinger.');
    blocked = true;
  }

  const segments = e.segments();
  return {
    gcode: blocked ? '' : e.lines.join('\n'),
    segments,
    ops: ops.map((o) => o.info),
    bounds: job.bounds,
    origin: job.origin,
    estimatedSeconds: estimateSeconds(segments, e.stops, options.accelX || ACCEL, options.accelY || ACCEL),
    cutDistanceMm: e.cutMm,
    travelDistanceMm: e.travelMm,
    maxPowerPct: Math.round(e.maxPct * 10) / 10,
    usesAir,
    warnings: [...new Set(warnings)],
    blocked,
  };
}

/** Fil til andre programmer. Ved »current« sættes et midlertidigt nulpunkt, hvor hovedet står. */
export function generateExportGcode(
  shapes: CadShape[],
  layers: Record<number, LayerConfig>,
  options: LaserCamOptions,
  images: Record<string, PixelBuffer> = {}
): LaserJobResult {
  const job = generateLaserGcode(shapes, layers, options, images);
  if (job.blocked || options.startFrom !== 'current') return job;
  return { ...job, gcode: `${job.gcode.replace('G90\n', 'G90\nG92 X0 Y0\n')}\nG92.1` };
}

/** Rammen om det, jobbet brænder, regnet om på samme måde som jobbet. */
export function generateFrameGcode(
  shapes: CadShape[],
  layers: Record<number, LayerConfig>,
  options: LaserCamOptions,
  firePercent = 0
): LaserFrameResult {
  const { bounds: b, toGcode, warnings, blocked, origin } = prepare(shapes, layers, options);
  if (blocked || !b) return { gcode: '', bounds: b, warnings, blocked: true };
  const s = firePercent > 0 ? Math.max(1, Math.round((Math.min(5, firePercent) / 100) * options.maxS)) : 0;
  const at = (p: Point) => {
    const g = toGcode(p);
    return `X${fmt(g.x)} Y${fmt(g.y)}`;
  };
  const corners = [
    { x: b.minX, y: b.maxY },
    { x: b.maxX, y: b.maxY },
    { x: b.maxX, y: b.minY },
    { x: b.minX, y: b.minY },
  ];
  const lines = [
    '; Kerfbound ramme',
    'G21',
    'G90',
    'M5',
    `G0 ${at(corners[0])}`,
    ...(s ? [`${options.useM4 ? 'M4' : 'M3'} S0`] : []),
    ...[1, 2, 3, 0].map((i) => `G1 ${at(corners[i])} S${s} F3000`),
    'M5',
  ];
  // Ved »current« skal hovedet tilbage, ellers starter jobbet et andet sted end rammen.
  if (options.startFrom !== 'absolute') lines.push(`G0 ${at(origin)}`);
  return { gcode: lines.join('\n'), bounds: b, warnings, blocked: false };
}
