// Tegneværktøjernes regnestykker: nye figurer, lag, markeringsramme og håndtag. Ingen DOM.
import type { Handle, SelectionFrame } from '../geometry/edit';
import { rotatePoint, shapeToPolylines, uid } from '../geometry';
import { defaultLayerFor } from '../layers';
import type { Bounds, CadShape, LayerConfig, LineShape, MachineMode, Point, TextShape, ToolId } from '../types';
import { formatNumber } from '../ui/number';
import { toScreen, type View } from './view';

export type DrawTool = 'rect' | 'ellipse' | 'polygon' | 'line';
export const isDrawTool = (tool: ToolId): tool is DrawTool => ['rect', 'ellipse', 'polygon', 'line'].includes(tool);

const CUT_LAYER = 0;

/** Laget til en ny figur: det aktive; dog aldrig tekst på skærelaget i laser. */
export function layerForNew(kind: CadShape['kind'], mode: MachineMode, active: number, layers: Record<number, LayerConfig>): number {
  return mode === 'laser' && kind === 'text' && active === CUT_LAYER ? defaultLayerFor('text', layers) : active;
}

/** Retter punktet ind, så linjen fra `from` går i hele trin af `step` grader. */
export function constrainAngle(from: Point, to: Point, step = 45): Point {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const snapped = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / ((step * Math.PI) / 180)) * ((step * Math.PI) / 180);
  const round = (v: number) => Number(v.toFixed(6));
  return { x: round(from.x + Math.cos(snapped) * length), y: round(from.y + Math.sin(snapped) * length) };
}

/** Figuren, der tegnes ved at trække fra `a` til `b`. null, hvis den ingen størrelse har. */
export function newShape(
  tool: DrawTool,
  a: Point,
  b: Point,
  opts: { square?: boolean; fromCenter?: boolean },
  layerId: number
): CadShape | null {
  const base = { id: uid(), layerId, rotation: 0 };
  if (tool === 'polygon') {
    const radius = Math.hypot(b.x - a.x, b.y - a.y);
    return radius < 0.5 ? null : { ...base, kind: 'polygon', name: 'Mangekant', cx: a.x, cy: a.y, radius, sides: 6 };
  }
  if (tool === 'line') {
    const end = opts.square ? constrainAngle(a, b) : b;
    const start = opts.fromCenter ? { x: 2 * a.x - end.x, y: 2 * a.y - end.y } : a;
    return Math.hypot(end.x - start.x, end.y - start.y) < 0.5
      ? null
      : { ...base, kind: 'line', name: 'Streg', x1: start.x, y1: start.y, x2: end.x, y2: end.y };
  }
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (opts.square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = side * (dx < 0 ? -1 : 1);
    dy = side * (dy < 0 ? -1 : 1);
  }
  const x0 = opts.fromCenter ? a.x - dx : a.x;
  const y0 = opts.fromCenter ? a.y - dy : a.y;
  const x = Math.min(x0, a.x + dx);
  const y = Math.min(y0, a.y + dy);
  const width = Math.abs(a.x + dx - x0);
  const height = Math.abs(a.y + dy - y0);
  if (width < 0.5 || height < 0.5) return null;
  return tool === 'rect'
    ? { ...base, kind: 'rect', name: 'Rektangel', x, y, width, height, cornerRadius: 0 }
    : { ...base, kind: 'ellipse', name: width === height ? 'Cirkel' : 'Oval', cx: x + width / 2, cy: y + height / 2, rx: width / 2, ry: height / 2 };
}

/* ---------- Tekst ---------- */

export function textName(text: string): string {
  const first = text.trim().split('\n')[0];
  return `Tekst »${first.length > 24 ? `${first.slice(0, 23)}…` : first}«`;
}

/** Har teksten stadig det navn, programmet selv gav den? */
export const hasAutoName = (s: TextShape) => !s.name || s.name === 'Tekst' || s.name === textName(s.text);

/** En ny, tom tekst, hvor venstre midte af første linje ligger ved `at`. */
export function newText(at: Point, layerId: number): TextShape {
  const fontSize = 24;
  return {
    id: uid(), name: 'Tekst', kind: 'text', layerId, rotation: 0, x: at.x, y: at.y - fontSize * 0.6,
    text: '', fontSize, fontFamily: 'sans-serif', letterSpacing: 0,
  };
}

/* ---------- Markering med ramme ---------- */

const inside = (p: Point, r: Bounds) => p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;

function crossesRect(a: Point, b: Point, r: Bounds): boolean {
  // Liang-Barsky: er der et stykke af linjen inden for rammen?
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - r.minX], [dx, r.maxX - a.x], [-dy, a.y - r.minY], [dy, r.maxY - a.y]]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Figurer, rammen fanger: dem, hvis streger den rører, og dem, den omslutter. En stor figur,
 * rammen ligger helt inde i, tages ikke med. Tekst og billeder fanges på deres kasse.
 */
export function marqueeHits(shapes: CadShape[], rect: Bounds, boundsOf: (s: CadShape) => Bounds): string[] {
  return shapes
    .filter((s) => {
      const b = boundsOf(s);
      if (b.maxX < rect.minX || b.minX > rect.maxX || b.maxY < rect.minY || b.minY > rect.maxY) return false;
      if (s.kind === 'text' || s.kind === 'image') return true;
      if (b.minX >= rect.minX && b.maxX <= rect.maxX && b.minY >= rect.minY && b.maxY <= rect.maxY) return true;
      return shapeToPolylines(s).some(({ points, closed }) =>
        points.some((a, i) => inside(a, rect) || ((closed || i + 1 < points.length) && crossesRect(a, points[(i + 1) % points.length], rect)))
      );
    })
    .map((s) => s.id);
}

/* ---------- Håndtag ---------- */

export type GripId = Handle | 'rotate' | 'p1' | 'p2';

export interface Grip {
  id: GripId;
  /** Placering på skærmen. */
  at: Point;
}

export function lineEnds(s: LineShape): [Point, Point] {
  const c = { x: (s.x1 + s.x2) / 2, y: (s.y1 + s.y2) / 2 };
  return [rotatePoint({ x: s.x1, y: s.y1 }, c, s.rotation), rotatePoint({ x: s.x2, y: s.y2 }, c, s.rotation)];
}

/**
 * Håndtagene om markeringen: hjørner, sider (når der er plads), drejeknap over toppen.
 * En enlig streg har i stedet et håndtag i hver ende.
 */
export function gripsFor(frame: SelectionFrame, line: LineShape | null, view: View, coarse: boolean): Grip[] {
  const lift = (coarse ? 36 : 24) / view.scale;
  const room = coarse ? 72 : 36;
  const { box, center, angle, handles } = frame;
  const top = rotatePoint({ x: (box.minX + box.maxX) / 2, y: box.minY - lift }, center, angle);
  const rotate: Grip = { id: 'rotate', at: toScreen(view, top) };
  if (line) {
    const [a, b] = lineEnds(line);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    // Drejeknappen står vinkelret på stregen, på den side, der vender opad.
    let n = { x: (b.y - a.y) / length, y: -(b.x - a.x) / length };
    if (n.y > 0) n = { x: -n.x, y: -n.y };
    return [
      { id: 'p1', at: toScreen(view, a) },
      { id: 'p2', at: toScreen(view, b) },
      { id: 'rotate', at: toScreen(view, { x: mid.x + n.x * lift, y: mid.y + n.y * lift }) },
    ];
  }
  const wide = (box.maxX - box.minX) * view.scale;
  const tall = (box.maxY - box.minY) * view.scale;
  const ids: Handle[] = ['nw', 'ne', 'se', 'sw'];
  if (wide >= room || tall < 1) ids.push('n', 's');
  if (tall >= room || wide < 1) ids.push('e', 'w');
  return [...ids.map((id) => ({ id, at: toScreen(view, handles[id]) })), rotate];
}

/** Det nærmeste håndtag inden for `radius`. I en lille markering skal man tættere på, så den stadig kan flyttes. */
export function gripAt(grips: Grip[], at: Point, radius: number, insideFrame: boolean): GripId | null {
  const corners = grips.filter((g) => g.id !== 'rotate');
  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  const small = corners.length > 1 && Math.max(spread(corners.map((g) => g.at.x)), spread(corners.map((g) => g.at.y))) < radius * 3;
  let best: GripId | null = null;
  let bestDistance = small && insideFrame ? radius / 2 : radius;
  for (const g of grips) {
    const d = Math.hypot(g.at.x - at.x, g.at.y - at.y);
    if (d <= bestDistance) {
      best = g.id;
      bestDistance = d;
    }
  }
  return best;
}

const CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
const DIRECTION: Partial<Record<GripId, number>> = { e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315 };

export function gripCursor(id: GripId, angle: number): string {
  if (id === 'rotate') return 'grab';
  if (id === 'p1' || id === 'p2') return 'crosshair';
  return CURSORS[Math.round((((DIRECTION[id]! + angle) % 180) + 180) % 180 / 45) % 4];
}

/** Målelinjens tal med dansk komma. */
export function measureLabel(a: Point, b: Point): string[] {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  // Vinklen regnes opad som positiv, så en vandret linje er 0° og op er 90°.
  const angle = (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI;
  return [
    `${formatNumber(Math.hypot(dx, dy), 1)} mm`,
    `ΔX ${formatNumber(dx, 1)} · ΔY ${formatNumber(dy, 1)} mm · ${formatNumber(angle, 1)}°`,
  ];
}
