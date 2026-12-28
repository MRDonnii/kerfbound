// Vinyljobbet samlet ét sted: konturer til Pi'en, alle indstillinger, forbrug og forhåndsvisning.
import { CadShape, LayerConfig, Point, VinylConfig } from '../types';
import { shapeToPolylines, signedArea } from './shapes';
import { boundsOf, cleanContour, clipHalf, Contour, freeSpans, pathLength, unionRects } from './camGeometry';
import { getTextOutline } from '../textOutline';

export interface VinylPreviewSegment {
  from: Point;
  to: Point;
  cut: boolean;
  kind: 'contour' | 'weed-box' | 'weed-line' | 'travel';
}

/** Koordinater som på skærmen: (0,0) øverst til venstre, y nedad. */
export interface VinylPreviewResult {
  segments: VinylPreviewSegment[];
  widthMm: number;
  heightMm: number;
  cutDistanceMm: number;
  travelDistanceMm: number;
  penLifts: number;
  estimatedSeconds: number;
}

export interface VinylSettings {
  scale: number;
  x: number;
  y: number;
  rotation: 0;
  mirror: false;
  copies: number;
  columns: number;
  spacing: number;
  area_x: number;
  area_y: number;
  machine_width: number;
  weed: 0;
  overcut: number;
  inside_first: boolean;
  return_to_origin: boolean;
  blade_offset: number;
}

export interface VinylBuildOptions {
  dry?: boolean;
  frame?: boolean;
  scale?: number;
  x?: number;
  y?: number;
  rotation?: 0 | 90 | 180 | 270;
}

/** Ét job til POST /api/jobs (og /api/jobs/preview): {name, design, settings, dry, frame}. */
export interface VinylBuiltJob {
  nameSuffix: string; // fx » (bane 1 af 2)«
  design: { paths: [number, number][][]; width: number; height: number }; // mm, y opad
  settings: VinylSettings;
  dry: boolean;
  frame: boolean;
  preview: VinylPreviewResult;
}

export interface VinylBuildResult {
  jobs: VinylBuiltJob[];
  warnings: string[];
  blocked: boolean;
  /** Motivets mål efter skala og rotation. */
  widthMm: number;
  heightMm: number;
  /** Forbrug for alle baner og kopier. */
  usedLengthMm: number;
  areaM2: number;
  priceKr: number;
  cutDistanceMm: number;
  estimatedSeconds: number;
}

const WEED_GAP = 1; // mm luft mellem afpilningslinje og motiv
const MAX_POINTS = 40000;
const UNITS = 40; // HPGL-enheder pr. mm

const mm = (n: number) => (Math.round(n * 10) / 10).toString().replace('.', ',');

type Kind = VinylPreviewSegment['kind'];
interface Piece extends Contour {
  kind: Exclude<Kind, 'travel'>;
}

export function buildVinylDesign(
  shapes: CadShape[],
  config: VinylConfig,
  layers: Record<number, LayerConfig>,
  options: VinylBuildOptions = {}
): VinylBuildResult {
  const warnings: string[] = [];
  const result: VinylBuildResult = {
    jobs: [], warnings, blocked: false, widthMm: 0, heightMm: 0,
    usedLengthMm: 0, areaM2: 0, priceKr: 0, cutDistanceMm: 0, estimatedSeconds: 0,
  };
  const block = (message: string) => {
    warnings.push(message);
    result.blocked = true;
    result.jobs = [];
    return result;
  };

  const skipped = { image: 0, hidden: 0, helper: 0 };
  const contours: Contour[] = [];
  const qr = new Map<string, ReturnType<typeof boundsOf>[]>();
  for (const shape of shapes) {
    if (config.colorFilter != null && shape.layerId !== config.colorFilter) continue;
    const layer = layers[shape.layerId];
    if (shape.hidden || layer?.show === false) skipped.hidden++;
    else if (!layer || layer.isTool || !layer.output) skipped.helper++;
    else if (shape.kind === 'image') skipped.image++;
    else {
      if (shape.kind === 'text' && shape.text.trim()) {
        const outline = getTextOutline(shape);
        if (!outline?.contours.length) return block(`Teksten »${shape.text}« kunne ikke laves til bogstaver. Vælg en anden skrift, og prøv igen.`);
        if (outline.missing.length) warnings.push(`Skriften mangler tegnene ${outline.missing.join(' ')} i »${shape.text}«. De bliver ikke skåret.`);
      }
      if (shape.kind === 'rect' && shape.name === 'QR-kode' && shape.groupId && !shape.rotation && !shape.cornerRadius) {
        const rect = boundsOf(shapeToPolylines(shape)[0].points);
        qr.set(shape.groupId, [...(qr.get(shape.groupId) ?? []), rect]);
        continue;
      }
      for (const poly of shapeToPolylines(shape)) {
        const c = cleanContour(poly.points, poly.closed);
        if (c) contours.push(c);
      }
    }
  }
  for (const rects of qr.values()) contours.push(...unionRects(rects));
  if (skipped.image) warnings.push(`${skipped.image} billede(r) skæres ikke. Spor dem til streger først.`);
  if (skipped.hidden) warnings.push(`${skipped.hidden} skjulte figur(er) er ikke med.`);
  if (skipped.helper) warnings.push(`${skipped.helper} figur(er) på hjælpelag eller slukkede lag er ikke med.`);
  if (!contours.length) return block('Der er intet at skære. Tegn eller importér noget, eller vælg en anden farve.');

  const scale = options.scale ?? 1;
  const rotation = options.rotation ?? 0;
  const copies = Math.round(config.copies);
  const x = options.x ?? 0;
  const y = options.y ?? 0;
  const weed = config.weed;
  const bladeOffset = config.bladeOffset ?? 0.25;
  for (const [value, min, max, label] of [
    [scale, 0.001, 1000, 'Skalering'],
    [copies, 1, 100, 'Antal kopier'],
    [config.columns, 1, 20, 'Antal kolonner'],
    [config.spacing, 0, 200, 'Mellemrum'],
    [weed, 0, 25, 'Afpilningsramme'],
    [config.overcut, 0, 2, 'Overskæring'],
    [bladeOffset, 0, 2, 'Knivforskydning'],
    [config.machineWidth, 10, 2000, 'Maskinens bredde'],
    [config.areaX, 10, config.machineWidth, 'Foliens bredde'],
    [config.areaY, 10, 10000, 'Foliens længde'],
    [x, 0, 2000, 'Start til siden'],
    [y, 0, 10000, 'Start på langs'],
  ] as [number, number, number, string][]) {
    if (!(value >= min && value <= max)) return block(`${label} skal være mellem ${mm(min)} og ${mm(max)}.`);
  }

  // Spejling og rotation om motivets eget mål, derefter y opad til plotteren.
  const src = boundsOf(contours.flatMap((c) => c.pts));
  const w0 = src.width, h0 = src.height;
  const place = (p: Point): Point => {
    let px = p.x - src.minX;
    const py = p.y - src.minY;
    if (config.mirrorX) px = w0 - px;
    const [rx, ry] =
      rotation === 90 ? [h0 - py, px] : rotation === 180 ? [w0 - px, h0 - py] : rotation === 270 ? [py, w0 - px] : [px, py];
    return { x: rx * scale, y: ((rotation % 180 ? w0 : h0) - ry) * scale };
  };
  const width = (rotation % 180 ? h0 : w0) * scale;
  const height = (rotation % 180 ? w0 : h0) * scale;
  result.widthMm = width;
  result.heightMm = height;
  const motif: Piece[] = contours.map((c) => ({ pts: c.pts.map(place), closed: c.closed, kind: 'contour' }));

  // Bane-deling, når motivet er bredere end folien.
  const laneWidth = config.areaX - x - 2 * weed;
  let lanes: { from: number; width: number; pieces: Piece[] }[];
  if (width <= laneWidth + 1e-6) {
    lanes = [{ from: 0, width, pieces: motif }];
  } else {
    const overlap = config.tileOverlap ?? 10;
    if (!(overlap >= 0 && laneWidth > overlap + 10)) return block('Folien er for smal til at dele motivet i baner. Gør overlappet eller rammen mindre.');
    const step = laneWidth - overlap;
    const count = Math.ceil((width - overlap - 1e-6) / step);
    lanes = Array.from({ length: count }, (_, i) => {
      const from = i * step;
      const to = Math.min(width, from + laneWidth);
      const pieces = motif.flatMap((piece) =>
        clipHalf(piece, from, false)
          .flatMap((c) => clipHalf(c, to, true))
          .map((c): Piece => ({ pts: c.pts.map((p) => ({ x: p.x - from, y: p.y })), closed: c.closed, kind: 'contour' }))
      );
      return { from, width: to - from, pieces };
    }).filter((lane) => lane.pieces.length);
    warnings.push(`Motivet er ${mm(width)} mm bredt og deles i ${lanes.length} baner med ${mm(overlap)} mm overlap.`);
  }

  const columns = lanes.length > 1 ? 1 : Math.min(Math.round(config.columns), copies);
  const rows = Math.ceil(copies / columns);
  const cellH = height + 2 * weed;
  const length = rows * cellH + (rows - 1) * config.spacing;
  if (y + length > config.areaY + 1e-6) {
    return block(`Jobbet bliver ${mm(y + length)} mm langt, men der er kun ${mm(config.areaY)} mm folie. Færre kopier eller flere kolonner hjælper.`);
  }
  const totalWidth = columns * (lanes[0].width + 2 * weed) + (columns - 1) * config.spacing;
  if (lanes.length === 1 && x + totalWidth > config.areaX + 1e-6) {
    return block(`${columns} kolonner fylder ${mm(x + totalWidth)} mm, men folien er ${mm(config.areaX)} mm bred. Vælg færre kolonner.`);
  }

  lanes.forEach((lane, laneIndex) => {
    const boxW = lane.width + 2 * weed, boxH = height + 2 * weed;
    const pieces: Piece[] = lane.pieces.map((p) => ({ ...p, pts: p.pts.map((q) => ({ x: q.x + weed, y: q.y + weed })) }));
    pieces.push(...weedingLines(pieces, boxW, boxH, config));
    if (weed > 0) {
      pieces.push({ pts: [{ x: 0, y: 0 }, { x: boxW, y: 0 }, { x: boxW, y: boxH }, { x: 0, y: boxH }], closed: true, kind: 'weed-box' });
    }
    const round = (n: number) => Math.round(n * 1e4) / 1e4;
    const paths = pieces.map((p) =>
      (p.closed ? [...p.pts, p.pts[0]] : p.pts).map((q): [number, number] => [round(Math.max(0, q.x)), round(Math.max(0, q.y))])
    );
    const size = boundsOf(paths.flat().map(([px, py]) => ({ x: px, y: py })));
    const design = { paths, width: size.maxX, height: size.maxY };
    const settings: VinylSettings = {
      scale: 1, x, y, rotation: 0, mirror: false,
      copies, columns, spacing: config.spacing,
      area_x: config.areaX, area_y: config.areaY, machine_width: config.machineWidth,
      weed: 0, overcut: config.overcut,
      inside_first: config.insideFirst, return_to_origin: config.returnToOrigin,
      blade_offset: bladeOffset,
    };
    const dry = Boolean(options.dry || options.frame);
    result.jobs.push({
      nameSuffix: lanes.length > 1 ? ` (bane ${laneIndex + 1} af ${lanes.length})` : '',
      design,
      settings,
      dry,
      frame: Boolean(options.frame),
      preview: previewPlan(design, settings, pieces.map((p) => p.kind), { dry, frame: Boolean(options.frame) }),
    });
  });
  const points = result.jobs.reduce((n, j) => Math.max(n, (j.design.paths.flat().length + 5) * copies), 0);
  if (points > MAX_POINTS) return block('Motivet og kopierne har for mange punkter til ét job. Vælg færre kopier.');

  result.usedLengthMm = (y + length) * result.jobs.length;
  result.areaM2 = (config.areaX * result.usedLengthMm) / 1e6;
  result.priceKr = result.areaM2 * (config.foilPricePerSqm ?? 65);
  result.cutDistanceMm = result.jobs.reduce((n, j) => n + j.preview.cutDistanceMm, 0);
  result.estimatedSeconds = result.jobs.reduce((n, j) => n + j.preview.estimatedSeconds, 0);
  return result;
}

/** Afpilningslinjer, der kun går, hvor der ikke er motiv: i den frieste højde/bredde nær midten. */
function weedingLines(pieces: Piece[], width: number, height: number, config: VinylConfig): Piece[] {
  const lines = (list: Contour[], length: number, across: number): [number, [number, number][]][] => {
    let best: [number, [number, number][]] | null = null;
    let score = -Infinity;
    for (let i = 0; i <= 20; i++) {
      const at = across * (0.3 + 0.02 * i);
      const free = freeSpans(list, at, length, WEED_GAP);
      const value = free.reduce((n, [a, b]) => n + b - a, 0) - Math.abs(at - across / 2) * 1e-3;
      if (value > score) {
        score = value;
        best = [at, free];
      }
    }
    return best && across > 30 ? [best] : [];
  };
  const out: Piece[] = [];
  const add = (a: Point, b: Point) => out.push({ pts: [a, b], closed: false, kind: 'weed-line' });
  if (config.weedingLines) {
    for (const [y, free] of lines(pieces, width, height)) for (const [a, b] of free) add({ x: a, y }, { x: b, y });
  }
  if (config.weedingVertical) {
    const turned = pieces.map((p) => ({ closed: p.closed, pts: p.pts.map((q) => ({ x: q.y, y: q.x })) }));
    for (const [x, free] of lines(turned, height, width)) for (const [a, b] of free) add({ x, y: a }, { x, y: b });
  }
  return out;
}

/** Samme rækkefølge, kopier og overskæring som Pi'ens plan, og samme takt som afsendelsen. */
function previewPlan(
  design: VinylBuiltJob['design'],
  settings: VinylSettings,
  kinds: Piece['kind'][],
  mode: { dry: boolean; frame: boolean }
): VinylPreviewResult {
  const paths = design.paths.map((pts, i) => ({ pts, kind: kinds[i] }));
  const area = (pts: [number, number][]) => {
    const closed = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
    return closed ? Math.abs(signedArea(pts.map(([x, y]) => ({ x, y })))) : 0;
  };
  if (settings.inside_first) paths.sort((a, b) => area(a.pts) - area(b.pts));

  let planned: { pts: [number, number][]; kind: Piece['kind'] }[] = [];
  let widthMm = 0, heightMm = 0;
  for (let i = 0; i < settings.copies; i++) {
    const ox = settings.x + (i % settings.columns) * (design.width + settings.spacing);
    const oy = settings.y + Math.floor(i / settings.columns) * (design.height + settings.spacing);
    widthMm = Math.max(widthMm, ox + design.width);
    heightMm = Math.max(heightMm, oy + design.height);
    for (const { pts, kind } of paths) {
      const line = pts.slice();
      const closed = area(pts) > 0;
      if (closed && settings.overcut > 0) {
        let left = settings.overcut;
        for (let k = 1; k < pts.length && left > 0; k++) {
          const [a, b] = [pts[k - 1], pts[k]];
          const l = pathLength({ pts: [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }], closed: false });
          if (!l) continue;
          const part = Math.min(1, left / l);
          line.push([a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part]);
          left -= l;
        }
      }
      planned.push({ pts: line.map(([x, y]) => [x + ox, y + oy]), kind });
    }
  }
  if (mode.frame && planned.length) {
    const b = boundsOf(planned.flatMap((p) => p.pts.map(([x, y]) => ({ x, y }))));
    planned = [{ pts: [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY], [b.minX, b.minY]], kind: 'contour' }];
  }

  const segments: VinylPreviewSegment[] = [];
  let cur = [0, 0];
  let cutDistanceMm = 0, travelDistanceMm = 0, penLifts = 0, seconds = 0;
  const screen = ([x, y]: number[]) => ({ x, y: heightMm - y });
  const move = (to: number[], cut: boolean, kind: Kind) => {
    const q = to.map((v) => Math.round(v * UNITS));
    const next = [q[0] / UNITS, q[1] / UNITS];
    const d = Math.hypot(next[0] - cur[0], next[1] - cur[1]);
    seconds += d / 30 + `PD${q[0]},${q[1]};`.length / 960 + 0.015;
    if (d === 0) return;
    segments.push({ from: screen(cur), to: screen(next), cut, kind: cut ? kind : 'travel' });
    if (cut) cutDistanceMm += d;
    else travelDistanceMm += d;
    cur = next;
  };
  for (const { pts, kind } of planned) {
    move(pts[0], false, kind);
    if (!mode.dry) penLifts++;
    for (const p of pts.slice(1)) move(p, !mode.dry, kind);
  }
  if (settings.return_to_origin || mode.frame) move([0, 0], false, 'travel');

  return { segments, widthMm, heightMm, cutDistanceMm, travelDistanceMm, penLifts, estimatedSeconds: seconds };
}

/** 15×15 mm prøvesnit med trekant til at indstille knivtryk og knivforskydning. */
export function generateTestCutSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="15mm" height="15mm" viewBox="0 0 15 15">
    <path d="M0 0 L15 0 L15 15 L0 15 Z" fill="none" stroke="#000" stroke-width="0.2"/>
    <path d="M7.5 2.5 L12.5 12.5 L2.5 12.5 Z" fill="none" stroke="#000" stroke-width="0.2"/>
  </svg>`;
}
