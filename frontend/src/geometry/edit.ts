// Redigering af markeringen. Rene funktioner: en gruppe er altid én enhed, og en
// enhed med en låst figur ændres ikke. `shapes` er altid hele tegningen.
import { Bounds, CadShape, PathShape, Point } from '../types';
import { BooleanOp, booleanShapes } from '../boolean';
import { convertToPaths, getRawCenter, getSelectionBounds, getShapeBounds, groupUnits, moveShape, rotatePoint, shapeToPolylines, uid } from './shapes';
import { createOffsetShapes, OffsetOptions } from './offset';

export interface Size {
  width: number;
  height: number;
}

export interface Edit {
  shapes: CadShape[];
  /** Det, der skal være markeret bagefter. */
  ids: string[];
}

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type AlignDir = 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom';
export type ReorderTo = 'front' | 'back' | 'forward' | 'backward';

const MIN_SIZE = 0.5;

const norm = (deg: number) => ((deg % 360) + 360) % 360;

const boxCenter = (b: Bounds): Point => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/** Markeringen udvidet med hele grupper, i tegnerækkefølge. */
export function expandSelection(shapes: CadShape[], ids: string[]): string[] {
  const wanted = new Set(ids);
  const groups = new Set(shapes.filter((s) => wanted.has(s.id) && s.groupId).map((s) => s.groupId));
  return shapes.filter((s) => wanted.has(s.id) || (s.groupId && groups.has(s.groupId))).map((s) => s.id);
}

function selected(shapes: CadShape[], ids: string[]): CadShape[] {
  const all = new Set(expandSelection(shapes, ids));
  return shapes.filter((s) => all.has(s.id));
}

/** De markerede enheder, der må ændres. */
function movableUnits(shapes: CadShape[], ids: string[]): CadShape[][] {
  return groupUnits(selected(shapes, ids)).filter((u) => !u.some((s) => s.locked));
}

const movable = (shapes: CadShape[], ids: string[]) => movableUnits(shapes, ids).flat();

function apply(shapes: CadShape[], changed: CadShape[]): CadShape[] {
  const byId = new Map(changed.map((s) => [s.id, s]));
  return shapes.map((s) => byId.get(s.id) ?? s);
}

/** Markeringens kasse. Låste tæller kun med, når der ikke er andet. */
export function selectionBox(shapes: CadShape[], ids: string[]): Bounds | null {
  const free = movable(shapes, ids);
  return getSelectionBounds(free.length ? free : selected(shapes, ids));
}

export function moveSelection(shapes: CadShape[], ids: string[], dx: number, dy: number): CadShape[] {
  return apply(shapes, movable(shapes, ids).map((s) => moveShape(s, dx, dy)));
}

// ---------------------------------------------------------------- Størrelse

/** Figuren med målene ganget i dens egne akser og midten flyttet til `to`. */
function sized(s: CadShape, a: number, b: number, to: Point): CadShape {
  const c = getRawCenter(s);
  const px = (x: number) => to.x + (x - c.x) * a;
  const py = (y: number) => to.y + (y - c.y) * b;
  switch (s.kind) {
    case 'rect': {
      const width = s.width * a;
      const height = s.height * b;
      return { ...s, width, height, x: to.x - width / 2, y: to.y - height / 2, cornerRadius: s.cornerRadius * Math.min(a, b) };
    }
    case 'image': {
      const width = s.width * a;
      const height = s.height * b;
      return { ...s, width, height, x: to.x - width / 2, y: to.y - height / 2 };
    }
    case 'ellipse':
      return { ...s, cx: to.x, cy: to.y, rx: s.rx * a, ry: s.ry * b };
    case 'polygon':
      return { ...s, cx: to.x, cy: to.y, radius: s.radius * a };
    case 'line':
      return { ...s, x1: px(s.x1), y1: py(s.y1), x2: px(s.x2), y2: py(s.y2) };
    case 'path':
      return { ...s, points: s.points.map((p) => ({ x: px(p.x), y: py(p.y) })) };
    case 'text':
      return { ...s, x: px(s.x), y: py(s.y), fontSize: s.fontSize * a, letterSpacing: s.letterSpacing * a };
  }
}

/** Samme figur som sti med samme drejning, så den kan strækkes. */
function asPath(s: CadShape): PathShape {
  const local = shapeToPolylines({ ...s, rotation: 0 })[0];
  const path: PathShape = {
    id: s.id,
    name: s.name,
    kind: 'path',
    layerId: s.layerId,
    rotation: s.rotation,
    groupId: s.groupId,
    locked: s.locked,
    hidden: s.hidden,
    points: local.points,
    closed: local.closed,
  };
  const b = getRawCenter(path);
  const moved = rotatePoint(b, getRawCenter(s), s.rotation);
  return moveShape(path, moved.x - b.x, moved.y - b.y) as PathShape;
}

/**
 * Skalerer (sx, sy) i akser drejet `angle` grader om punktet `anchor`, som ligger
 * fast. Tekst strækkes aldrig skævt; figurer, der ville blive vredet, bliver til stier.
 */
function scaleShape(s: CadShape, angle: number, sx: number, sy: number, anchor: Point): CadShape {
  const map = (q: Point): Point => {
    const l = rotatePoint(q, anchor, -angle);
    return rotatePoint({ x: anchor.x + (l.x - anchor.x) * sx, y: anchor.y + (l.y - anchor.y) * sy }, anchor, angle);
  };
  const to = map(getRawCenter(s));
  if (Math.abs(sx - sy) < 1e-9) return sized(s, sx, sx, to);
  if (s.kind === 'text') return sized(s, Math.min(sx, sy), Math.min(sx, sy), to);

  const circle = s.kind === 'ellipse' && Math.abs(s.rx - s.ry) < 1e-6;
  const rel = circle ? 0 : (((s.rotation - angle) % 180) + 180) % 180;
  const upright = rel < 0.01 || rel > 179.99;
  const onSide = Math.abs(rel - 90) < 0.01;
  const shape = circle ? { ...s, rotation: angle } : s;
  if (upright || onSide) {
    const local = shape.kind === 'polygon' ? asPath(shape) : shape;
    const at = local === shape ? to : map(getRawCenter(local));
    return upright ? sized(local, sx, sy, at) : sized(local, sy, sx, at);
  }
  if (s.kind === 'image') {
    const r = (rel * Math.PI) / 180;
    return sized(s, Math.hypot(sx * Math.cos(r), sy * Math.sin(r)), Math.hypot(sx * Math.sin(r), sy * Math.cos(r)), to);
  }
  if (s.kind === 'line') {
    const [a, b] = shapeToPolylines(s)[0].points.map(map);
    return { ...s, rotation: 0, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  }
  return { ...asPath(s), rotation: 0, points: shapeToPolylines(s)[0].points.map(map) };
}

/** En enlig tekst kan kun skaleres med samme forhold i begge retninger. */
const singleText = (list: CadShape[]) => list.length === 1 && list[0].kind === 'text';

const factor = (wanted: number, current: number) => (current > 1e-6 ? Math.max(MIN_SIZE, wanted) / current : 1);

/** Sætter kassens position og mål (talfelterne). Øverste venstre hjørne ligger fast. */
export function resizeSelection(
  shapes: CadShape[],
  ids: string[],
  patch: { x?: number; y?: number; w?: number; h?: number },
  lockAspect: boolean
): CadShape[] {
  const free = movable(shapes, ids);
  const box = getSelectionBounds(free);
  if (!box) return shapes;
  let sx = patch.w !== undefined ? factor(patch.w, box.width) : 1;
  let sy = patch.h !== undefined ? factor(patch.h, box.height) : 1;
  if (lockAspect || singleText(free)) {
    if (patch.w !== undefined && box.width > 1e-6) sy = sx;
    else if (patch.h !== undefined && box.height > 1e-6) sx = sy;
  }
  const scaled =
    sx === 1 && sy === 1 ? free : free.map((s) => scaleShape(s, 0, sx, sy, { x: box.minX, y: box.minY }));
  const now = getSelectionBounds(scaled)!;
  const dx = (patch.x ?? box.minX) - now.minX;
  const dy = (patch.y ?? box.minY) - now.minY;
  return apply(shapes, scaled.map((s) => moveShape(s, dx, dy)));
}

export interface SelectionFrame {
  /** Kassens drejning i grader; 0 for grupper og flere figurer. */
  angle: number;
  /** Drejningspunktet, `box` er drejet om. */
  center: Point;
  /** Kassen i egne akser (før drejning). */
  box: Bounds;
  /** Håndtagenes placering på tegnefladen. */
  handles: Record<Handle, Point>;
}

const HANDLE_DIRS: Record<Handle, [number, number]> = {
  nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0],
};

const pick = (dir: number, lo: number, hi: number) => (dir < 0 ? lo : dir > 0 ? hi : (lo + hi) / 2);

/** Rammen om det, der kan skaleres: en enlig figur i dens egne akser, ellers en lige kasse. */
export function selectionFrame(shapes: CadShape[], ids: string[]): SelectionFrame | null {
  const free = movable(shapes, ids);
  if (!free.length) return null;
  const single = free.length === 1 ? free[0] : null;
  const box = single ? getShapeBounds({ ...single, rotation: 0 }) : getSelectionBounds(free)!;
  const angle = single ? single.rotation : 0;
  const center = single ? getRawCenter(single) : boxCenter(box);
  const handles = {} as Record<Handle, Point>;
  for (const [name, [hx, hy]] of Object.entries(HANDLE_DIRS) as [Handle, [number, number]][]) {
    handles[name] = rotatePoint({ x: pick(hx, box.minX, box.maxX), y: pick(hy, box.minY, box.maxY) }, center, angle);
  }
  return { angle, center, box, handles };
}

/**
 * Træk i et håndtag. `shapes` er tegningen, som den så ud, da trækket begyndte.
 * Det modsatte hjørne (eller midten) ligger fast.
 */
export function resizeFromHandle(
  shapes: CadShape[],
  ids: string[],
  handle: Handle,
  pointer: Point,
  opts: { lockAspect?: boolean; fromCenter?: boolean } = {}
): CadShape[] {
  const frame = selectionFrame(shapes, ids);
  if (!frame) return shapes;
  const free = movable(shapes, ids);
  const { box, center, angle } = frame;
  const [hx, hy] = HANDLE_DIRS[handle];
  const local = rotatePoint(pointer, center, -angle);
  const anchor = {
    x: opts.fromCenter ? pick(0, box.minX, box.maxX) : pick(-hx, box.minX, box.maxX),
    y: opts.fromCenter ? pick(0, box.minY, box.maxY) : pick(-hy, box.minY, box.maxY),
  };
  const reach = opts.fromCenter ? 2 : 1;
  let sx = hx ? factor((local.x - anchor.x) * hx * reach, box.width) : 1;
  let sy = hy ? factor((local.y - anchor.y) * hy * reach, box.height) : 1;
  if (opts.lockAspect || singleText(free)) {
    const k = hx && hy ? (box.width > 1e-6 && box.height > 1e-6 ? Math.max(sx, sy) : box.width > 1e-6 ? sx : sy) : hx ? sx : sy;
    sx = sy = k;
  }
  const fixed = rotatePoint(anchor, center, angle);
  return apply(shapes, free.map((s) => scaleShape(s, angle, sx, sy, fixed)));
}

// ---------------------------------------------------------------- Rotation og spejling

/** Drejningen, som talfeltet viser. */
export function selectionRotation(shapes: CadShape[], ids: string[]): number {
  return (movable(shapes, ids)[0] ?? selected(shapes, ids)[0])?.rotation ?? 0;
}

/** Et tal drejer så mange grader videre; {to} sætter drejningen. Alt drejer om fælles midte. */
export function rotateSelection(
  shapes: CadShape[],
  ids: string[],
  rotation: number | { to: number },
  pivot?: Point
): CadShape[] {
  const free = movable(shapes, ids);
  if (!free.length) return shapes;
  const delta = typeof rotation === 'number' ? rotation : rotation.to - free[0].rotation;
  const about = pivot ?? (free.length === 1 ? getRawCenter(free[0]) : boxCenter(getSelectionBounds(free)!));
  return apply(
    shapes,
    free.map((s) => {
      const from = getRawCenter(s);
      const to = rotatePoint(from, about, delta);
      return { ...moveShape(s, to.x - from.x, to.y - from.y), rotation: norm(s.rotation + delta) };
    })
  );
}

/** 'h' bytter om på venstre og højre, 'v' på top og bund. */
function mirrorOne(s: CadShape, axis: 'h' | 'v', pivot: Point): CadShape {
  const h = axis === 'h';
  const c = getRawCenter(s);
  const to = { x: h ? 2 * pivot.x - c.x : c.x, y: h ? c.y : 2 * pivot.y - c.y };
  const px = (x: number) => to.x + (h ? c.x - x : x - c.x);
  const py = (y: number) => to.y + (h ? y - c.y : c.y - y);
  const rotation = norm(-s.rotation);
  switch (s.kind) {
    case 'rect':
      return { ...s, x: s.x + to.x - c.x, y: s.y + to.y - c.y, rotation };
    case 'ellipse':
      return { ...s, cx: to.x, cy: to.y, rotation };
    case 'polygon':
      // Grundformen er spejlsymmetrisk om den lodrette akse; lodret spejling er derfor også en halv omgang.
      return { ...s, cx: to.x, cy: to.y, rotation: h ? rotation : norm(180 - s.rotation) };
    case 'line':
      return { ...s, x1: px(s.x1), y1: py(s.y1), x2: px(s.x2), y2: py(s.y2), rotation };
    case 'path':
      return { ...s, points: s.points.map((p) => ({ x: px(p.x), y: py(p.y) })), rotation };
    case 'text':
      return {
        ...s,
        x: s.x + to.x - c.x,
        y: s.y + to.y - c.y,
        mirrored: !s.mirrored,
        rotation: h ? rotation : norm(180 - s.rotation),
      };
    case 'image':
      return {
        ...s,
        x: s.x + to.x - c.x,
        y: s.y + to.y - c.y,
        ...(h ? { flipX: !s.flipX } : { flipY: !s.flipY }),
        rotation,
      };
  }
}

export function mirrorSelection(shapes: CadShape[], ids: string[], axis: 'h' | 'v'): CadShape[] {
  const free = movable(shapes, ids);
  const box = getSelectionBounds(free);
  if (!box) return shapes;
  return apply(shapes, free.map((s) => mirrorOne(s, axis, boxCenter(box))));
}

// ---------------------------------------------------------------- Placering

/** Én enhed justeres til bordet, flere til markeringens kasse (låste kan være holdepunkt). */
export function alignSelection(shapes: CadShape[], ids: string[], dir: AlignDir, bed: Size): CadShape[] {
  const all = selected(shapes, ids);
  if (!all.length) return shapes;
  const ref =
    groupUnits(all).length === 1
      ? { minX: 0, minY: 0, maxX: bed.width, maxY: bed.height }
      : getSelectionBounds(all)!;
  const moved = movableUnits(shapes, ids).flatMap((unit) => {
    const b = getSelectionBounds(unit)!;
    const dx =
      dir === 'left' ? ref.minX - b.minX
      : dir === 'right' ? ref.maxX - b.maxX
      : dir === 'cx' ? (ref.minX + ref.maxX - b.minX - b.maxX) / 2
      : 0;
    const dy =
      dir === 'top' ? ref.minY - b.minY
      : dir === 'bottom' ? ref.maxY - b.maxY
      : dir === 'cy' ? (ref.minY + ref.maxY - b.minY - b.maxY) / 2
      : 0;
    return unit.map((s) => moveShape(s, dx, dy));
  });
  return apply(shapes, moved);
}

/** Flytter hele markeringen samlet til bordets midte. */
export function centerOnBed(shapes: CadShape[], ids: string[], bed: Size): CadShape[] {
  const box = getSelectionBounds(movable(shapes, ids));
  if (!box) return shapes;
  const c = boxCenter(box);
  return moveSelection(shapes, ids, bed.width / 2 - c.x, bed.height / 2 - c.y);
}

/** Lige store mellemrum mellem mindst tre enheder. Yderste bliver liggende, hvis der er plads. */
export function distributeSelection(shapes: CadShape[], ids: string[], axis: 'h' | 'v'): CadShape[] {
  const items = movableUnits(shapes, ids).map((unit) => {
    const b = getSelectionBounds(unit)!;
    return axis === 'h'
      ? { unit, min: b.minX, size: b.width }
      : { unit, min: b.minY, size: b.height };
  });
  if (items.length < 3) return shapes;
  items.sort((a, b) => a.min + a.size / 2 - (b.min + b.size / 2));
  const last = items[items.length - 1];
  const span = last.min + last.size - items[0].min;
  const gap = Math.max(0, (span - items.reduce((sum, i) => sum + i.size, 0)) / (items.length - 1));
  let at = items[0].min;
  const moved = items.flatMap(({ unit, min, size }) => {
    const d = at - min;
    at += size + gap;
    return unit.map((s) => moveShape(s, axis === 'h' ? d : 0, axis === 'h' ? 0 : d));
  });
  return apply(shapes, moved);
}

// ---------------------------------------------------------------- Kopier, grupper, rækkefølge

/** Kopier med nye id'er; hver gruppe får sit eget nye gruppe-id, og kopier er ulåste. */
export function cloneShapes(list: CadShape[]): CadShape[] {
  const groups = new Map<string, string>();
  return list.map((s) => {
    let groupId = s.groupId;
    if (groupId) {
      if (!groups.has(groupId)) groups.set(groupId, uid());
      groupId = groups.get(groupId);
    }
    const copy = { ...s, id: uid(), ...(groupId && { groupId }), locked: false };
    if (copy.kind === 'path') copy.points = copy.points.map((p) => ({ ...p }));
    return copy;
  });
}

export function copyShapes(shapes: CadShape[], ids: string[]): CadShape[] {
  return cloneShapes(selected(shapes, ids));
}

export function pasteShapes(shapes: CadShape[], clipboard: CadShape[], dx = 10, dy = 10): Edit {
  const added = cloneShapes(clipboard).map((s) => moveShape(s, dx, dy));
  return { shapes: [...shapes, ...added], ids: added.map((s) => s.id) };
}

export function duplicateSelection(shapes: CadShape[], ids: string[], dx = 10, dy = 10): Edit {
  return pasteShapes(shapes, selected(shapes, ids), dx, dy);
}

export function groupSelection(shapes: CadShape[], ids: string[]): Edit {
  const free = movable(shapes, ids);
  if (free.length < 2) return { shapes, ids: expandSelection(shapes, ids) };
  const groupId = uid();
  return { shapes: apply(shapes, free.map((s) => ({ ...s, groupId }))), ids: free.map((s) => s.id) };
}

export function ungroupSelection(shapes: CadShape[], ids: string[]): Edit {
  const free = movable(shapes, ids);
  return {
    shapes: apply(shapes, free.map(({ groupId: _, ...s }) => s as CadShape)),
    ids: expandSelection(shapes, ids),
  };
}

export function deleteSelection(shapes: CadShape[], ids: string[]): CadShape[] {
  const gone = new Set(movable(shapes, ids).map((s) => s.id));
  return shapes.filter((s) => !gone.has(s.id));
}

export function reorderSelection(shapes: CadShape[], ids: string[], to: ReorderTo): CadShape[] {
  const moving = new Set(movable(shapes, ids).map((s) => s.id));
  const units = groupUnits(shapes);
  const isMoving = (u: CadShape[]) => moving.has(u[0].id);
  if (to === 'front' || to === 'back') {
    const rest = units.filter((u) => !isMoving(u));
    const picked = units.filter(isMoving);
    return (to === 'front' ? [...rest, ...picked] : [...picked, ...rest]).flat();
  }
  if (to === 'backward') units.reverse();
  for (let i = units.length - 2; i >= 0; i--) {
    if (isMoving(units[i]) && !isMoving(units[i + 1])) [units[i], units[i + 1]] = [units[i + 1], units[i]];
  }
  if (to === 'backward') units.reverse();
  return units.flat();
}

// ---------------------------------------------------------------- Dubletter

type Segment = [Point, Point];

const DUP_TOLERANCE = 0.05;

function segmentsOf(s: CadShape): Segment[] {
  return shapeToPolylines(s).flatMap(({ points, closed }) => {
    const n = closed ? points.length : points.length - 1;
    const out: Segment[] = [];
    for (let i = 0; i < n; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (Math.hypot(b.x - a.x, b.y - a.y) > DUP_TOLERANCE) out.push([a, b]);
    }
    return out;
  });
}

/** Er stykket allerede dækket af de beholdte streger på samme linje? */
function covered([a, b]: Segment, kept: Segment[]): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const off = (p: Point) => Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
  const along = (p: Point) => (p.x - a.x) * ux + (p.y - a.y) * uy;
  const spans = kept
    .filter(([p, q]) => off(p) <= DUP_TOLERANCE && off(q) <= DUP_TOLERANCE)
    .map(([p, q]) => [Math.min(along(p), along(q)), Math.max(along(p), along(q))])
    .sort((x, y) => x[0] - y[0]);
  let reach = 0;
  for (const [from, to] of spans) {
    if (from > reach + DUP_TOLERANCE) break;
    reach = Math.max(reach, to);
  }
  return reach >= len - DUP_TOLERANCE;
}

/**
 * Fjerner figurer, hvis hver eneste streg allerede skæres af andre på samme lag.
 * Tekst og billeder fjernes kun, når de er helt ens. Skjulte røres ikke.
 */
export function removeDuplicateLines(shapes: CadShape[]): { shapes: CadShape[]; removed: number } {
  const items = shapes
    .filter((s) => !s.hidden)
    .map((s) => {
      const segs = s.kind === 'text' || s.kind === 'image' ? [] : segmentsOf(s);
      return { s, segs, length: segs.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0) };
    })
    // Låste først, derefter de længste, så en løs streg oven på en ramme er den, der ryger.
    .sort((a, b) => Number(!!b.s.locked) - Number(!!a.s.locked) || b.length - a.length);
  const kept = new Map<number, Segment[]>();
  const exact = new Set<string>();
  const gone = new Set<string>();
  for (const { s, segs } of items) {
    if (s.kind === 'text' || s.kind === 'image') {
      const { id: _, name: __, groupId: ___, locked: ____, ...rest } = s;
      const key = JSON.stringify(rest);
      if (exact.has(key) && !s.locked) gone.add(s.id);
      exact.add(key);
      continue;
    }
    const layer = kept.get(s.layerId) ?? [];
    kept.set(s.layerId, layer);
    if (!s.locked && segs.length && segs.every((seg) => covered(seg, layer))) gone.add(s.id);
    else layer.push(...segs);
  }
  return { shapes: shapes.filter((s) => !gone.has(s.id)), removed: gone.size };
}

// ---------------------------------------------------------------- Ramt figur

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

function insideOdd(p: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) / (b.y - a.y)) * (b.x - a.x)) inside = !inside;
  }
  return inside;
}

/**
 * Figuren under punktet: tæt på stregen, eller inde i en udfyldt flade
 * (`isFilled`), tekst eller billede. Den mindste vinder. Skjulte rammes ikke.
 */
export function hitTest(
  shapes: CadShape[],
  point: Point,
  tolerance: number,
  isFilled: (s: CadShape) => boolean = () => false
): CadShape | null {
  let best: CadShape | null = null;
  let bestArea = Infinity;
  const fillParity = new Map<string, number>();
  const containing: CadShape[] = [];
  const consider = (s: CadShape) => {
    const b = getShapeBounds(s);
    const area = b.width * b.height;
    if (area <= bestArea) {
      best = s;
      bestArea = area;
    }
  };
  for (const s of shapes) {
    if (s.hidden) continue;
    if (s.kind === 'text' || s.kind === 'image') {
      const local = rotatePoint(point, getRawCenter(s), -s.rotation);
      const b = getShapeBounds({ ...s, rotation: 0 });
      if (local.x >= b.minX - tolerance && local.x <= b.maxX + tolerance && local.y >= b.minY - tolerance && local.y <= b.maxY + tolerance) {
        consider(s);
      }
      continue;
    }
    const polys = shapeToPolylines(s);
    const onLine = polys.some(({ points, closed }) =>
      points.some((a, i) => (closed || i + 1 < points.length) && segmentDistance(point, a, points[(i + 1) % points.length]) <= tolerance)
    );
    if (onLine) consider(s);
    if (!isFilled(s)) continue;
    const odd = polys.filter((p) => p.closed && insideOdd(point, p.points)).length % 2;
    if (!odd) continue;
    containing.push(s);
    const key = s.groupId ? `${s.groupId}/${s.layerId}` : s.id;
    fillParity.set(key, (fillParity.get(key) ?? 0) + 1);
  }
  // I en gruppe er en indre kontur et hul, så fladen tæller kun ved et ulige antal.
  for (const s of containing) {
    if (fillParity.get(s.groupId ? `${s.groupId}/${s.layerId}` : s.id)! % 2) consider(s);
  }
  return best;
}

// ---------------------------------------------------------------- Punktredigering

/** Uden gentagne punkter. En "åben" sti, der ender, hvor den begynder, er lukket. */
export function cleanPath(path: PathShape): PathShape {
  const same = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
  const points = path.points.filter((p, i) => i === 0 || !same(p, path.points[i - 1]));
  let closed = path.closed;
  if (points.length > 2 && same(points[0], points[points.length - 1])) {
    if (!closed && points.length < 4) return { ...path, points };
    points.pop();
    closed = true;
  }
  return { ...path, points, closed };
}

/** Punkterne, hvor de ses på tegnefladen. Indeks i de øvrige funktioner følger denne liste. */
export function nodePoints(path: PathShape): Point[] {
  return shapeToPolylines(cleanPath(path))[0]?.points ?? [];
}

/** Stien med disse synlige punkter; drejningen beholdes. */
function fromWorld(path: PathShape, world: Point[], closed: boolean): PathShape {
  const origin = { x: 0, y: 0 };
  const points = world.map((p) => rotatePoint(p, origin, -path.rotation));
  const mid = getRawCenter({ ...path, points });
  const turned = rotatePoint(mid, origin, path.rotation);
  return { ...path, closed, points: points.map((p) => ({ x: p.x + turned.x - mid.x, y: p.y + turned.y - mid.y })) };
}

export function moveNode(path: PathShape, index: number, to: Point): PathShape {
  const clean = cleanPath(path);
  const world = nodePoints(clean);
  if (!world[index]) return path;
  world[index] = to;
  return fromWorld(clean, world, clean.closed);
}

/** Nyt punkt midt mellem `index` og det næste. Efter sidste punkt i en åben sti er der intet. */
export function insertNode(path: PathShape, index: number): PathShape {
  const clean = cleanPath(path);
  const world = nodePoints(clean);
  if (!world[index] || (!clean.closed && index === world.length - 1)) return path;
  const a = world[index];
  const b = world[(index + 1) % world.length];
  world.splice(index + 1, 0, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  return fromWorld(clean, world, clean.closed);
}

/** Sletter punktet, medmindre stien så ikke længere er en figur. */
export function deleteNode(path: PathShape, index: number): PathShape {
  const clean = cleanPath(path);
  const world = nodePoints(clean);
  if (!world[index] || world.length <= (clean.closed ? 3 : 2)) return path;
  world.splice(index, 1);
  return fromWorld(clean, world, clean.closed);
}

export function setPathClosed(path: PathShape, closed: boolean): PathShape {
  const clean = cleanPath(path);
  if (clean.closed === closed || (closed && clean.points.length < 3)) return path;
  return fromWorld(clean, nodePoints(clean), closed);
}

// ---------------------------------------------------------------- Omdannelser

/** Gør figurer til stier. Billeder og tekst uden omrids bliver stående og meldes i `skipped`. */
export function convertSelectionToPath(shapes: CadShape[], ids: string[]): Edit & { skipped: CadShape[] } {
  const made = new Map<string, CadShape[]>();
  const skipped: CadShape[] = [];
  for (const s of movable(shapes, ids)) {
    if (s.kind === 'path') continue;
    const paths = convertToPaths(s);
    if (paths.length) made.set(s.id, paths);
    else skipped.push(s);
  }
  const next = shapes.flatMap((s) => made.get(s.id) ?? [s]);
  const result = expandSelection(shapes, ids).flatMap((id) => made.get(id)?.map((p) => p.id) ?? [id]);
  return { shapes: next, ids: result, skipped };
}

export function offsetSelection(shapes: CadShape[], ids: string[], distanceMm: number, opts: OffsetOptions = {}): Edit {
  const added = createOffsetShapes(selected(shapes, ids), distanceMm, opts);
  return { shapes: [...shapes, ...added], ids: added.map((s) => s.id) };
}

export function booleanSelection(shapes: CadShape[], ids: string[], op: BooleanOp): Edit & { message?: string } {
  const unchanged = { shapes, ids: expandSelection(shapes, ids) };
  const free = movable(shapes, ids);
  const result = booleanShapes(free, op);
  if (!result) return { ...unchanged, message: 'Markér mindst to lukkede figurer. Streger og billeder kan ikke bruges.' };
  if (!result.paths.length) {
    return { ...unchanged, message: 'Der blev ikke noget tilbage. Tjek at figurerne overlapper.' };
  }
  const used = new Set(result.used.map((s) => s.id));
  const at = shapes.findIndex((s) => used.has(s.id));
  const next = shapes.filter((s) => !used.has(s.id));
  next.splice(at, 0, ...result.paths);
  return {
    shapes: next,
    ids: result.paths.map((p) => p.id),
    ...(used.size < free.length && { message: 'Streger, billeder og figurer på andre lag i grupperne er ikke ændret.' }),
  };
}

// ---------------------------------------------------------------- Ophængningshul

/**
 * Sætter et hul øverst i markeringens yderste kontur, så både hul og `margin`
 * ligger inde i emnet og fri af alt andet. null, når der ikke er plads.
 */
export function addHangingHole(shapes: CadShape[], ids: string[], diameter = 4, margin = 3): Edit | null {
  const chosen = selected(shapes, ids).filter((s) => s.kind !== 'text');
  let outer: { shape: CadShape; ring: Point[]; area: number } | null = null;
  for (const shape of chosen) {
    for (const poly of shapeToPolylines(shape)) {
      if (!poly.closed) continue;
      const b = getShapeBounds(shape);
      if (!outer || b.width * b.height > outer.area) outer = { shape, ring: poly.points, area: b.width * b.height };
    }
  }
  if (!outer) return null;

  const r = diameter / 2;
  const need = r + margin;
  const lines: Segment[] = [];
  const boxes: Bounds[] = [];
  for (const s of shapes) {
    if (s.hidden) continue;
    if (s.kind === 'text' || s.kind === 'image') boxes.push(getShapeBounds(s));
    else lines.push(...segmentsOf(s));
  }
  const free = (p: Point) =>
    insideOdd(p, outer!.ring) &&
    lines.every(([a, b]) => segmentDistance(p, a, b) >= need - 1e-6) &&
    boxes.every((b) => Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minY - p.y, 0, p.y - b.maxY)) >= need);

  const box = getShapeBounds(outer.shape);
  const mid = (box.minX + box.maxX) / 2;
  // Midt på emnet først; ellers stadig længere ud til siderne.
  for (let off = 0; off <= box.width / 2; off += 1) {
    for (const x of off ? [mid - off, mid + off] : [mid]) {
      for (let y = box.minY + need; y <= box.minY + box.height / 2; y += 0.25) {
        if (!free({ x, y })) continue;
        const groupId = outer.shape.groupId ?? uid();
        const hole: CadShape = {
          id: uid(),
          name: `Ophængningshul Ø${String(diameter).replace('.', ',')}`,
          kind: 'ellipse',
          layerId: outer.shape.layerId,
          groupId,
          rotation: 0,
          cx: x,
          cy: y,
          rx: r,
          ry: r,
        };
        const next = shapes.map((s) => (s.id === outer!.shape.id ? { ...s, groupId } : s));
        return { shapes: [...next, hole], ids: [hole.id] };
      }
    }
  }
  return null;
}
