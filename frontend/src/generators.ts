// Alle generatorer giver almindelige figurer på lag, så de går gennem samme tjek
// og forhåndsvisning som andre job. Fejl kastes med en dansk besked.
import QRCode from 'qrcode';
import { Bounds, CadShape, LayerConfig, LayerMode, Point, TextShape } from './types';
import { clip } from './geometry/clip';
import { offsetRings } from './geometry/offset';
import { getRawCenter, getSelectionBounds, getShapeBounds, moveShape, uid } from './geometry/shapes';
import { cloneShapes, expandSelection, rotateSelection, Size } from './geometry/edit';

export interface GenLayers {
  cut: number;
  engrave: number;
  /** Stregmarkering (pyntestreger, der ikke må fyldes). Standard er lag 2. */
  mark?: number;
}

export interface GenContext {
  layers: GenLayers;
  bed: Size;
  /** Hele tegningen; det nye lægges, hvor der er ledigt. */
  existing: CadShape[];
}

export interface GenResult {
  shapes: CadShape[];
  /** Lagindstillinger, der skal flettes ind, for at resultatet virker. */
  layerPatches?: Record<number, Partial<LayerConfig>>;
  /** Figurer, resultatet erstatter. */
  removeIds?: string[];
  warning?: string;
}

export type TextMeasure = (text: TextShape) => { width: number; height: number };

export const measureText: TextMeasure = (s) => getShapeBounds({ ...s, rotation: 0 });

const EDGE = 5;
const GAP = 4;
const CELL = 2;

const mm = (n: number) => String(Math.round(n * 10) / 10).replace('.', ',');

// ---------------------------------------------------------------- Placering

/** Første ledige plads på bordet, rækkevis fra øverste venstre hjørne. */
export function findFreeSpot(occupied: Bounds[], size: Size, bed: Size): Point | null {
  const cols = Math.floor(bed.width / CELL);
  const rows = Math.floor(bed.height / CELL);
  const taken = new Int32Array((cols + 1) * (rows + 1));
  const grid = new Uint8Array(cols * rows);
  for (const b of occupied) {
    const x1 = Math.min(cols, Math.ceil((b.maxX + GAP) / CELL));
    const y1 = Math.min(rows, Math.ceil((b.maxY + GAP) / CELL));
    for (let y = Math.max(0, Math.floor((b.minY - GAP) / CELL)); y < y1; y++) {
      for (let x = Math.max(0, Math.floor((b.minX - GAP) / CELL)); x < x1; x++) grid[y * cols + x] = 1;
    }
  }
  const at = (x: number, y: number) => y * (cols + 1) + x;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      taken[at(x + 1, y + 1)] = grid[y * cols + x] + taken[at(x, y + 1)] + taken[at(x + 1, y)] - taken[at(x, y)];
    }
  }
  const w = Math.ceil(size.width / CELL - 1e-9);
  const h = Math.ceil(size.height / CELL - 1e-9);
  const start = Math.ceil(EDGE / CELL);
  for (let y = start; y * CELL + size.height <= bed.height - EDGE + 1e-6; y++) {
    for (let x = start; x * CELL + size.width <= bed.width - EDGE + 1e-6; x++) {
      const x2 = Math.min(cols, x + w);
      const y2 = Math.min(rows, y + h);
      if (taken[at(x2, y2)] - taken[at(x, y2)] - taken[at(x2, y)] + taken[at(x, y)] === 0) {
        return { x: x * CELL, y: y * CELL };
      }
    }
  }
  return null;
}

const occupiedBoxes = (existing: CadShape[]) => existing.filter((s) => !s.hidden).map(getShapeBounds);

/** Flytter delene samlet hen på en ledig plads. `pad` er luft, der skal holdes fri i siderne. */
function place(parts: CadShape[], ctx: GenContext, what: string, pad = 0, occupied = occupiedBoxes(ctx.existing)): CadShape[] {
  const box = getSelectionBounds(parts)!;
  const size = { width: box.width + pad * 2, height: box.height + pad * 2 };
  const { bed } = ctx;
  if (size.width > bed.width - EDGE * 2 || size.height > bed.height - EDGE * 2) {
    throw new Error(
      `${what} fylder ${mm(size.width)} × ${mm(size.height)} mm og kan ikke være på bordet (${mm(bed.width)} × ${mm(bed.height)} mm). Gør den mindre.`
    );
  }
  const spot = findFreeSpot(occupied, size, bed);
  if (!spot) throw new Error(`Der er ikke ledig plads til ${what.toLowerCase()} på bordet. Flyt eller slet noget først.`);
  return parts.map((s) => moveShape(s, spot.x + pad - box.minX, spot.y + pad - box.minY));
}

/** Lag, der hverken bruges af tegningen eller af generatorens faste lag. */
function freeLayers(ctx: GenContext, count: number, what: string): number[] {
  const used = new Set([ctx.layers.cut, ctx.layers.engrave, ctx.layers.mark ?? 2, ...ctx.existing.map((s) => s.layerId)]);
  const free = Array.from({ length: 30 }, (_, i) => i).filter((i) => i > 1 && !used.has(i));
  if (free.length < count) {
    throw new Error(`${what} skal bruge ${count} ledige lag, men der er kun ${free.length}. Vælg færre felter.`);
  }
  return free.slice(0, count);
}

const testLayer = (name: string, mode: LayerMode, speed: number, power: number, order: number): Partial<LayerConfig> => ({
  name,
  mode,
  speed,
  power,
  minPower: power,
  order,
  passes: 1,
  zStep: 0,
  kerf: 0,
  fillAngle: 0,
  airAssist: false,
  output: true,
  show: true,
  tabsEnabled: false,
  subLayers: undefined,
});

function textShape(text: string, layerId: number, fontSize: number, name = text): TextShape {
  return { id: uid(), name, kind: 'text', layerId, rotation: 0, x: 0, y: 0, text, fontSize, fontFamily: 'sans-serif', letterSpacing: 0 };
}

/** Teksten med sin midte i c. */
export function centerText(s: TextShape, c: Point, measure: TextMeasure = measureText): TextShape {
  const size = measure(s);
  return { ...s, x: c.x - size.width / 2, y: c.y - size.height / 2 };
}

/** Teksten centreret i c og gjort mindre, hvis den er bredere end maxWidth. */
export function fitText(s: TextShape, c: Point, maxWidth: number, measure: TextMeasure = measureText): TextShape {
  const { width } = measure(s);
  const fitted = width > maxWidth ? { ...s, fontSize: (s.fontSize * maxWidth) / width } : s;
  return centerText(fitted, c, measure);
}

const rect = (name: string, layerId: number, x: number, y: number, width: number, height: number, cornerRadius = 0): CadShape => ({
  id: uid(), name, kind: 'rect', layerId, rotation: 0, x, y, width, height, cornerRadius,
});

// ---------------------------------------------------------------- Materialetest og fokus

export interface MaterialTestParams {
  rows: number; // hastighedstrin
  cols: number; // effekttrin
  minSpeed: number;
  maxSpeed: number;
  minPower: number;
  maxPower: number;
  cellSize: number;
  gap: number;
  mode: 'line' | 'fill';
  lineInterval: number;
  cutBorder: boolean;
  borderSpeed: number;
  borderPower: number;
}

const step = (min: number, max: number, i: number, n: number) => (n <= 1 ? min : Math.round(min + ((max - min) * i) / (n - 1)));

export function generateMaterialTest(p: MaterialTestParams, ctx: GenContext): GenResult {
  const what = 'Materialetesten';
  const layers = freeLayers(ctx, p.rows * p.cols + (p.cutBorder ? 1 : 0), what);
  const patches: Record<number, Partial<LayerConfig>> = {};
  const pitch = p.cellSize + p.gap;
  const fontSize = Math.max(2, Math.min(6, p.cellSize * 0.35, pitch / 2.8));
  const shapes: CadShape[] = [];
  const label = (text: string, c: Point) => shapes.push(centerText(textShape(text, ctx.layers.engrave, fontSize, `Testtal ${text}`), c));

  for (let r = 0; r < p.rows; r++) {
    const speed = step(p.minSpeed, p.maxSpeed, r, p.rows);
    const text = textShape(String(speed), ctx.layers.engrave, fontSize, `Testtal ${speed}`);
    label(text.text, { x: -measureText(text).width / 2 - 2, y: r * pitch + p.cellSize / 2 });
    for (let c = 0; c < p.cols; c++) {
      const power = step(p.minPower, p.maxPower, c, p.cols);
      const i = r * p.cols + c;
      patches[layers[i]] = {
        ...testLayer(`Test ${speed} mm/min · ${power} %`, p.mode, speed, power, 2 + i),
        lineInterval: p.lineInterval,
      };
      shapes.push(rect(`Testfelt ${speed} mm/min · ${power} %`, layers[i], c * pitch, r * pitch, p.cellSize, p.cellSize));
    }
  }
  for (let c = 0; c < p.cols; c++) {
    label(`${step(p.minPower, p.maxPower, c, p.cols)}%`, { x: c * pitch + p.cellSize / 2, y: -fontSize });
  }
  const title = textShape('Hastighed mm/min · effekt %', ctx.layers.engrave, fontSize, 'Testoverskrift');
  shapes.push({ ...title, x: 0, y: -fontSize * 3 });

  if (p.cutBorder) {
    const b = getSelectionBounds(shapes)!;
    const id = layers[layers.length - 1];
    patches[id] = { ...testLayer('Testkort · ramme', 'line', p.borderSpeed, p.borderPower, 97), airAssist: true };
    shapes.push(rect('Materialetest ramme', id, b.minX - GAP, b.minY - GAP, b.width + GAP * 2, b.height + GAP * 2, 2));
  }
  const groupId = uid();
  return { shapes: place(shapes.map((s) => ({ ...s, groupId })), ctx, what), layerPatches: patches };
}

export interface FocusRampParams {
  lines: number;
  lengthMm: number;
  spacingMm: number;
  speed: number;
  power: number;
}

export function generateFocusRamp(p: FocusRampParams, ctx: GenContext): GenResult {
  const what = 'Fokustesten';
  const [layerId] = freeLayers(ctx, 1, what);
  const count = Math.max(3, Math.round(p.lines));
  const mid = Math.floor(count / 2);
  const groupId = uid();
  const shapes = Array.from({ length: count }, (_, i): CadShape => {
    const extra = i === mid ? 5 : 0;
    const x = i * p.spacingMm;
    return {
      id: uid(),
      name: i === mid ? `Fokuslinje ${i + 1} (midte)` : `Fokuslinje ${i + 1}`,
      kind: 'line',
      layerId,
      groupId,
      rotation: 0,
      x1: x,
      y1: -extra,
      x2: x,
      y2: p.lengthMm + extra,
    };
  });
  return {
    shapes: place(shapes, ctx, what),
    layerPatches: { [layerId]: testLayer('Fokustest', 'line', p.speed, p.power, 2) },
  };
}

// ---------------------------------------------------------------- Kasse med fingersamlinger

export interface BoxMakerParams {
  width: number;
  depth: number;
  height: number;
  thickness: number;
  fingerWidth: number;
  kerf: number;
  includeLid: boolean;
}

type Axis = 'x' | 'y' | 'z';

interface Face {
  name: string;
  normal: Axis;
  atEnd: boolean;
  u: Axis;
  v: Axis;
}

// Rækkefølgen er forrangen: den første flade ejer hjørnet og de lige fingre på en fælles kant.
const FACES: Face[] = [
  { name: 'Bund', normal: 'z', atEnd: false, u: 'x', v: 'y' },
  { name: 'Låg', normal: 'z', atEnd: true, u: 'x', v: 'y' },
  { name: 'Forside', normal: 'y', atEnd: false, u: 'x', v: 'z' },
  { name: 'Bagside', normal: 'y', atEnd: true, u: 'x', v: 'z' },
  { name: 'Venstre', normal: 'x', atEnd: false, u: 'y', v: 'z' },
  { name: 'Højre', normal: 'x', atEnd: true, u: 'y', v: 'z' },
];

/** Delepunkter langs en kant: hjørne, et ulige antal fingre, hjørne. */
function breaks(length: number, thickness: number, finger: number): number[] {
  const inner = length - 2 * thickness;
  let n = Math.max(1, 2 * Math.round((inner / Math.max(3, finger) - 1) / 2) + 1);
  if (n === 1 && inner / 3 >= 3) n = 3;
  return [0, ...Array.from({ length: n + 1 }, (_, i) => thickness + (inner * i) / n), length];
}

/** Sidernes omrids (ydre mål, z opad vist som y nedad), uden kerf. */
function boxOutlines(p: BoxMakerParams): { name: string; ring: Point[] }[] {
  const size = { x: p.width, y: p.depth, z: p.height };
  const cuts = {
    x: breaks(size.x, p.thickness, p.fingerWidth),
    y: breaks(size.y, p.thickness, p.fingerWidth),
    z: breaks(size.z, p.thickness, p.fingerWidth),
  };
  const faces = FACES.filter((f) => p.includeLid || f.name !== 'Låg');
  const faceAt = (normal: Axis, atEnd: boolean) => faces.find((f) => f.normal === normal && f.atEnd === atEnd);

  return faces.map((face) => {
    const cu = cuts[face.u];
    const cv = cuts[face.v];
    const cells: Point[][] = [];
    for (let i = 0; i + 1 < cu.length; i++) {
      for (let j = 0; j + 1 < cv.length; j++) {
        const endU = i === 0 || i === cu.length - 2;
        const endV = j === 0 || j === cv.length - 2;
        const touching = [face];
        const nu = endU ? faceAt(face.u, i !== 0) : undefined;
        const nv = endV ? faceAt(face.v, j !== 0) : undefined;
        if (nu) touching.push(nu);
        if (nv) touching.push(nv);
        touching.sort((a, b) => FACES.indexOf(a) - FACES.indexOf(b));
        let owner = touching[0];
        // En kant mellem to flader deles i fingre; hjørnerne går til den med forrang.
        if (touching.length === 2 && endU !== endV) {
          const finger = (endU ? j : i) - 1;
          owner = touching[finger % 2];
        }
        if (owner !== face) continue;
        const y = (v: number) => (face.v === 'z' ? size.z - v : v);
        cells.push([
          { x: cu[i], y: y(cv[j]) },
          { x: cu[i + 1], y: y(cv[j]) },
          { x: cu[i + 1], y: y(cv[j + 1]) },
          { x: cu[i], y: y(cv[j + 1]) },
        ]);
      }
    }
    return { name: face.name, ring: clip([cells], (w) => w[0] !== 0)[0] };
  });
}

export function generateFingerBox(p: BoxMakerParams, ctx: GenContext): GenResult {
  const minimum = Math.ceil(2 * p.thickness + Math.max(3, p.thickness));
  if (Math.min(p.width, p.depth, p.height) < minimum) {
    throw new Error(`Kassen er for lille til pladen. Bredde, dybde og højde skal være mindst ${minimum} mm.`);
  }
  // Strålen fjerner en halv kerf på hver side af stregen, så omridset lægges den halve kerf ud.
  const panels: CadShape[] = boxOutlines(p).map(({ name, ring }) => ({
    id: uid(),
    name: `Kasse · ${name}`,
    kind: 'path',
    layerId: ctx.layers.cut,
    rotation: 0,
    points: offsetRings([ring], p.kerf / 2, 'sharp')[0],
    closed: true,
  }));

  let x = 0;
  let y = 0;
  let row = 0;
  const laid = panels.map((s) => {
    const b = getShapeBounds(s);
    if (x > 0 && x + b.width > ctx.bed.width - EDGE * 2) {
      x = 0;
      y += row + GAP;
      row = 0;
    }
    const moved = moveShape(s, x - b.minX, y - b.minY);
    x += b.width + GAP;
    row = Math.max(row, b.height);
    return moved;
  });

  const all = getSelectionBounds(laid)!;
  const occupied = occupiedBoxes(ctx.existing);
  if (all.width <= ctx.bed.width - EDGE * 2 && all.height <= ctx.bed.height - EDGE * 2 && findFreeSpot(occupied, all, ctx.bed)) {
    return { shapes: place(laid, ctx, 'Kassen') };
  }
  // Ikke plads til blokken: siderne fordeles enkeltvis i hullerne.
  const shapes: CadShape[] = [];
  for (const panel of panels) {
    const [moved] = place([panel], ctx, `Siden »${panel.name}«`, 0, occupied);
    shapes.push(moved);
    occupied.push(getShapeBounds(moved));
  }
  return { shapes };
}

// ---------------------------------------------------------------- Kopier i gitter og cirkel

function outsideWarning(shapes: CadShape[], bed: Size): string | undefined {
  const b = getSelectionBounds(shapes);
  const outside = b && (b.minX < 0 || b.minY < 0 || b.maxX > bed.width || b.maxY > bed.height);
  return outside ? 'Nogle af kopierne ligger uden for bordet. Fortryd, eller flyt dem ind.' : undefined;
}

function selection(shapes: CadShape[], ids: string[]): { list: CadShape[]; box: Bounds } {
  const wanted = new Set(expandSelection(shapes, ids));
  const list = shapes.filter((s) => wanted.has(s.id));
  const box = getSelectionBounds(list);
  if (!box) throw new Error('Markér først det, der skal kopieres.');
  return { list, box };
}

/** Kun de nye kopier; originalen bliver liggende. */
export function generateGridArray(
  shapes: CadShape[],
  ids: string[],
  rows: number,
  cols: number,
  gapX: number,
  gapY: number,
  bed: Size
): GenResult {
  const { list, box } = selection(shapes, ids);
  const out: CadShape[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c === 0) continue;
      out.push(...cloneShapes(list).map((s) => moveShape(s, c * (box.width + gapX), r * (box.height + gapY))));
    }
  }
  return { shapes: out, warning: outsideWarning(out, bed) };
}

export function generateCircularArray(
  shapes: CadShape[],
  ids: string[],
  count: number,
  radiusMm: number,
  rotateWithCircle: boolean,
  bed: Size
): GenResult {
  const { list, box } = selection(shapes, ids);
  const from = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const hub = { x: from.x, y: from.y + radiusMm };
  const out: CadShape[] = [];
  for (let i = 1; i < count; i++) {
    const deg = (360 * i) / count;
    const copy = cloneShapes(list);
    if (rotateWithCircle) {
      out.push(...rotateSelection(copy, copy.map((s) => s.id), deg, hub));
    } else {
      const rad = ((deg - 90) * Math.PI) / 180;
      const dx = hub.x + Math.cos(rad) * radiusMm - from.x;
      const dy = hub.y + Math.sin(rad) * radiusMm - from.y;
      out.push(...copy.map((s) => moveShape(s, dx, dy)));
    }
  }
  return { shapes: out, warning: outsideWarning(out, bed) };
}

// ---------------------------------------------------------------- Hurtigformer

export type QuickShape = 'star' | 'heart' | 'keychain' | 'shield' | 'arrow';

export function createQuickShape(preset: QuickShape, ctx: GenContext): GenResult {
  const layerId = ctx.layers.cut;
  const path = (name: string, points: Point[]): CadShape => ({ id: uid(), name, kind: 'path', layerId, rotation: 0, points, closed: true });
  const pts = (list: [number, number][]) => list.map(([x, y]) => ({ x, y }));
  let shapes: CadShape[];
  if (preset === 'star') {
    shapes = [path('Stjerne', Array.from({ length: 10 }, (_, i) => {
      const r = i % 2 === 0 ? 30 : 13;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      return { x: Math.cos(a) * r, y: Math.sin(a) * r };
    }))];
  } else if (preset === 'heart') {
    shapes = [path('Hjerte', Array.from({ length: 96 }, (_, i) => {
      const t = (i / 96) * Math.PI * 2;
      const x = 16 * Math.sin(t) ** 3;
      const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      return { x: x * 1.8, y: y * 1.8 };
    }))];
  } else if (preset === 'arrow') {
    shapes = [path('Pil', pts([[-35, -10], [5, -10], [5, -22], [35, 0], [5, 22], [5, 10], [-35, 10]]))];
  } else if (preset === 'shield') {
    shapes = [path('Skjold', pts([[-25, -30], [25, -30], [25, 2], [16, 20], [0, 32], [-16, 20], [-25, 2]]))];
  } else {
    const groupId = uid();
    shapes = [
      { id: uid(), name: 'Nøglering · Hul', kind: 'ellipse', layerId, groupId, rotation: 0, cx: -22, cy: 0, rx: 2.5, ry: 2.5 },
      { ...rect('Nøglering · Ramme', layerId, -30, -12, 60, 24, 12), groupId },
    ];
  }
  return { shapes: place(shapes, ctx, 'Formen') };
}

// ---------------------------------------------------------------- Buetekst

/** Ét drejet tekstobjekt pr. synligt tegn; mellemrum fylder kun på buen. */
export function generateCurvedText(
  text: string,
  radius: number,
  fontSize: number,
  spreadDeg: number,
  ctx: GenContext,
  measure: TextMeasure = measureText
): GenResult {
  const chars = Array.from(text.trim());
  if (!chars.length) throw new Error('Skriv en tekst først.');
  const groupId = uid();
  const stepDeg = chars.length > 1 ? spreadDeg / (chars.length - 1) : 0;
  const shapes = chars.flatMap((ch, i): CadShape[] => {
    if (!ch.trim()) return [];
    const deg = chars.length > 1 ? -spreadDeg / 2 + i * stepDeg : 0;
    const rad = ((deg - 90) * Math.PI) / 180;
    const glyph = textShape(ch, ctx.layers.engrave, fontSize, `Buetekst »${ch}«`);
    const at = { x: Math.cos(rad) * radius, y: Math.sin(rad) * radius };
    return [{ ...centerText(glyph, at, measure), groupId, rotation: (deg + 360) % 360 }];
  });
  return { shapes: place(shapes, ctx, 'Bueteksten') };
}

// ---------------------------------------------------------------- Stregkode

export type BarcodeFormat = 'code39' | 'code128';

const CODE39: Record<string, string> = {
  '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn',
  '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw',
  '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', A: 'wnnnnwnnw', B: 'nnwnnwnnw',
  C: 'wnwnnwnnn', D: 'nnnnwwnnw', E: 'wnnnwwnnn', F: 'nnwnwwnnn',
  G: 'nnnnnwwnw', H: 'wnnnnwwnn', I: 'nnwnnwwnn', J: 'nnnnwwwnn',
  K: 'wnnnnnnww', L: 'nnwnnnnww', M: 'wnwnnnnwn', N: 'nnnnwnnww',
  O: 'wnnnwnnwn', P: 'nnwnwnnwn', Q: 'nnnnnnwww', R: 'wnnnnnwwn',
  S: 'nnwnnnwwn', T: 'nnnnwnwwn', U: 'wwnnnnnnw', V: 'nwwnnnnnw',
  W: 'wwwnnnnnn', X: 'nwnnwnnnw', Y: 'wwnnwnnnn', Z: 'nwwnwnnnn',
  '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn',
  $: 'nwnwnwnnn', '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn',
};

// Modulbredder for Code 128, værdi 0-106 (streg og mellemrum på skift).
export const CODE128 = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 ' +
  '232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 ' +
  '313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 ' +
  '111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 ' +
  '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 ' +
  '114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

/** Skiftevis streg og mellemrum i mm, begyndende med en streg. */
function barcodeWidths(text: string, format: BarcodeFormat, narrow: number): number[] {
  const chars = Array.from(text);
  const valid = (ch: string) => (format === 'code39' ? ch !== '*' && ch in CODE39 : ch >= ' ' && ch <= '~');
  const bad = [...new Set(chars.filter((ch) => !valid(ch)))];
  if (bad.length) {
    const allowed = format === 'code39' ? 'A-Z, 0-9, mellemrum og - . $ / + %' : 'bogstaver uden æ, ø og å, tal og almindelige tegn';
    throw new Error(`Stregkoden kan ikke indeholde: ${bad.join(' ')}. Brug ${allowed}.`);
  }
  if (format === 'code39') {
    return ['*', ...chars, '*'].flatMap((ch, i, all) => {
      const widths = Array.from(CODE39[ch], (c) => (c === 'w' ? narrow * 2.5 : narrow));
      return i < all.length - 1 ? [...widths, narrow] : widths;
    });
  }
  const values = chars.map((ch) => ch.charCodeAt(0) - 32);
  const check = values.reduce((sum, v, i) => sum + v * (i + 1), 104) % 103;
  return [104, ...values, check, 106].flatMap((v) => Array.from(CODE128[v], (n) => Number(n) * narrow));
}

export function generateBarcode(
  text: string,
  format: BarcodeFormat,
  barHeight: number,
  narrowWidth: number,
  ctx: GenContext,
  measure: TextMeasure = measureText
): GenResult {
  const code = format === 'code39' ? text.toUpperCase() : text;
  if (!code.trim()) throw new Error('Skriv koden først.');
  const groupId = uid();
  const layerId = ctx.layers.engrave;
  const shapes: CadShape[] = [];
  let x = 0;
  barcodeWidths(code, format, narrowWidth).forEach((w, i) => {
    if (i % 2 === 0) shapes.push({ ...rect('Stregkode', layerId, x, 0, w, barHeight), groupId });
    x += w;
  });
  const fontSize = Math.max(3, Math.min(6, barHeight * 0.25));
  const label = textShape(code, layerId, fontSize, 'Stregkode tekst');
  shapes.push({ ...fitText(label, { x: x / 2, y: barHeight + 1 + fontSize / 2 }, x, measure), groupId });
  // Stillezonen på ti smalle streger skal være tom, ellers kan koden ikke læses.
  return { shapes: place(shapes, ctx, 'Stregkoden', narrowWidth * 10) };
}

// ---------------------------------------------------------------- QR-kode

export function wifiPayload(ssid: string, password: string): string {
  if (!ssid.trim()) throw new Error('Skriv netværkets navn først.');
  const esc = (s: string) => s.replace(/[\\;,:"]/g, '\\$&');
  return password ? `WIFI:T:WPA;S:${esc(ssid)};P:${esc(password)};;` : `WIFI:T:nopass;S:${esc(ssid)};;`;
}

export function generateQrCode(content: string, sizeMm: number, ctx: GenContext): GenResult {
  if (!content.trim()) throw new Error('Skriv en tekst eller et link først.');
  let qr;
  try {
    qr = QRCode.create(content, { errorCorrectionLevel: 'M' });
  } catch {
    throw new Error('Teksten er for lang til en QR-kode. Forkort den.');
  }
  const { size: count, data } = qr.modules;
  const cell = sizeMm / count;
  const groupId = uid();
  const shapes: CadShape[] = [];
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (!data[r * count + c]) continue;
      let end = c + 1;
      while (end < count && data[r * count + end]) end++;
      shapes.push({ ...rect('QR-kode', ctx.layers.engrave, c * cell, r * cell, (end - c) * cell, cell), groupId });
      c = end;
    }
  }
  return {
    shapes: place(shapes, ctx, 'QR-koden', cell * 4),
    warning: cell < 0.6 ? `Felterne er kun ${mm(cell)} mm. Gør koden større, så den kan scannes.` : undefined,
  };
}

// ---------------------------------------------------------------- Navneskilte

/** Bredeste tekst om c, der går fri af alt i skabelonen (rammer om c tæller med deres egen bredde). */
function roomFor(text: TextShape, c: Point, others: CadShape[], measure: TextMeasure): number {
  const { height } = measure(text);
  let half = Infinity;
  for (const s of others) {
    const b = getShapeBounds(s);
    if (b.minX < c.x && b.maxX > c.x && b.minY < c.y && b.maxY > c.y) {
      half = Math.min(half, c.x - b.minX - 2, b.maxX - c.x - 2);
    } else if (b.minY < c.y + height / 2 && b.maxY > c.y - height / 2) {
      half = Math.min(half, b.maxX <= c.x ? c.x - b.maxX - 1 : b.minX - c.x - 1);
    }
  }
  return Math.max(1, half * 2);
}

/**
 * Ét skilt pr. navn i et gitter. Er `templateIds` sat, bruges de figurer som
 * skabelon og erstattes; navnet sættes i skabelonens første tekst eller midt på.
 */
export function generateNameplates(
  names: string[],
  templateIds: string[],
  columns: number,
  ctx: GenContext,
  measure: TextMeasure = measureText
): GenResult {
  const list = names.map((n) => n.trim()).filter(Boolean);
  if (!list.length) throw new Error('Skriv mindst ét navn.');
  const wanted = new Set(expandSelection(ctx.existing, templateIds));
  const template = ctx.existing.filter((s) => wanted.has(s.id));
  const box = getSelectionBounds(template);
  const source = template.find((s): s is TextShape => s.kind === 'text');
  const others = template.filter((s) => s !== source);

  const plates = list.map((name): CadShape[] => {
    const groupId = uid();
    const label = `Skilt »${name}«`;
    if (!box) return [{ ...centerText(textShape(name, ctx.layers.engrave, 16, label), { x: 0, y: 0 }, measure), groupId }];
    const base = source ?? textShape(name, ctx.layers.engrave, box.height * 0.4, label);
    const center = source ? getRawCenter(source) : { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    const text = { ...base, id: uid(), text: name, name: label };
    const room = others.length ? roomFor(text, center, others, measure) : Infinity;
    return [...cloneShapes(others), fitText(text, center, room, measure)].map((s) => ({ ...s, groupId }));
  });

  const boxes = plates.map((p) => getSelectionBounds(p)!);
  const cellW = Math.max(...boxes.map((b) => b.width));
  const cellH = Math.max(...boxes.map((b) => b.height));
  const fit = Math.floor((ctx.bed.width - EDGE * 2 + GAP) / (cellW + GAP));
  const cols = Math.max(1, Math.min(columns, fit));
  const grid = plates.flatMap((plate, i) => {
    const b = boxes[i];
    const dx = (i % cols) * (cellW + GAP) + (cellW - b.width) / 2 - b.minX;
    const dy = Math.floor(i / cols) * (cellH + GAP) + (cellH - b.height) / 2 - b.minY;
    return plate.map((s) => moveShape(s, dx, dy));
  });
  const removeIds = template.filter((s) => !s.locked).map((s) => s.id);
  const remaining = ctx.existing.filter((s) => !removeIds.includes(s.id));
  const what = `${list.length} skilte`;
  return { shapes: place(grid, { ...ctx, existing: remaining }, what), removeIds };
}
