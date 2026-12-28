import { Bounds, CadShape, PathShape, Point, TextShape } from '../types';
import { textBox, textContours } from '../textOutline';

export function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function rotatePoint(p: Point, center: Point, deg: number): Point {
  if (!deg) return p;
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return {
    x: center.x + dx * c - dy * s,
    y: center.y + dx * s + dy * c,
  };
}

const CHORD_TOLERANCE_MM = 0.02;

/** Antal stykker i en hel cirkel, så korden højst afviger 0,02 mm; deleligt med 4. */
export function curveSteps(radius: number): number {
  if (radius <= CHORD_TOLERANCE_MM) return 64;
  const n = Math.PI / Math.acos(1 - CHORD_TOLERANCE_MM / radius);
  return Math.max(64, Math.ceil(n / 4) * 4);
}

export function getRawCenter(shape: CadShape): Point {
  switch (shape.kind) {
    case 'rect':
      return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
    case 'ellipse':
      return { x: shape.cx, y: shape.cy };
    case 'polygon':
      return { x: shape.cx, y: shape.cy };
    case 'line':
      return { x: (shape.x1 + shape.x2) / 2, y: (shape.y1 + shape.y2) / 2 };
    case 'path': {
      if (shape.points.length === 0) return { x: 0, y: 0 };
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of shape.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    }
    case 'text': {
      const box = textBox(shape);
      return { x: shape.x + box.width / 2, y: shape.y + box.height / 2 };
    }
    case 'image':
      return { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 };
  }
}

export function shapeToPolylines(shape: CadShape): { points: Point[]; closed: boolean }[] {
  const center = getRawCenter(shape);
  const rot = (pts: Point[]) =>
    shape.rotation ? pts.map((p) => rotatePoint(p, center, shape.rotation)) : pts;

  switch (shape.kind) {
    case 'rect': {
      const { x, y, width: w, height: h } = shape;
      const r = Math.min(shape.cornerRadius || 0, Math.abs(w) / 2, Math.abs(h) / 2);
      if (r <= 0.01) {
        return [
          {
            points: rot([
              { x, y },
              { x: x + w, y },
              { x: x + w, y: y + h },
              { x, y: y + h },
            ]),
            closed: true,
          },
        ];
      }
      const pts: Point[] = [];
      const segs = Math.max(6, curveSteps(r) / 4);
      const corners = [
        { cx: x + w - r, cy: y + r, a0: -Math.PI / 2, a1: 0 },
        { cx: x + w - r, cy: y + h - r, a0: 0, a1: Math.PI / 2 },
        { cx: x + r, cy: y + h - r, a0: Math.PI / 2, a1: Math.PI },
        { cx: x + r, cy: y + r, a0: Math.PI, a1: (3 * Math.PI) / 2 },
      ];
      for (const c of corners) {
        for (let i = 0; i <= segs; i++) {
          const a = c.a0 + ((c.a1 - c.a0) * i) / segs;
          pts.push({ x: c.cx + Math.cos(a) * r, y: c.cy + Math.sin(a) * r });
        }
      }
      return [{ points: rot(pts), closed: true }];
    }
    case 'ellipse': {
      const steps = curveSteps(Math.max(Math.abs(shape.rx), Math.abs(shape.ry)));
      const pts: Point[] = [];
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        pts.push({
          x: shape.cx + Math.cos(a) * shape.rx,
          y: shape.cy + Math.sin(a) * shape.ry,
        });
      }
      return [{ points: rot(pts), closed: true }];
    }
    case 'polygon': {
      const n = Math.max(3, Math.round(shape.sides));
      const pts: Point[] = [];
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
        pts.push({
          x: shape.cx + Math.cos(a) * shape.radius,
          y: shape.cy + Math.sin(a) * shape.radius,
        });
      }
      return [{ points: rot(pts), closed: true }];
    }
    case 'line':
      return [{ points: rot([{ x: shape.x1, y: shape.y1 }, { x: shape.x2, y: shape.y2 }]), closed: false }];
    case 'path':
      return [{ points: rot(shape.points), closed: shape.closed }];
    case 'text':
      return textContours(shape).map((points) => ({ points: rot(points), closed: true }));
    case 'image':
      return [
        {
          points: rot([
            { x: shape.x, y: shape.y },
            { x: shape.x + shape.width, y: shape.y },
            { x: shape.x + shape.width, y: shape.y + shape.height },
            { x: shape.x, y: shape.y + shape.height },
          ]),
          closed: true,
        },
      ];
  }
}

/** Tekstens mål er serverens tekstboks, ikke bogstavernes yderpunkter. */
function textBoxPolyline(shape: TextShape): { points: Point[] }[] {
  const { width, height } = textBox(shape);
  const center = getRawCenter(shape);
  const points = [
    { x: shape.x, y: shape.y },
    { x: shape.x + width, y: shape.y },
    { x: shape.x + width, y: shape.y + height },
    { x: shape.x, y: shape.y + height },
  ];
  return [{ points: points.map((p) => rotatePoint(p, center, shape.rotation)) }];
}

export function getShapeBounds(shape: CadShape): Bounds {
  const polys = shape.kind === 'text' ? textBoxPolyline(shape) : shapeToPolylines(shape);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of polys) {
    for (const p of poly.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function getSelectionBounds(shapes: CadShape[]): Bounds | null {
  if (shapes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    const b = getShapeBounds(s);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function moveShape(shape: CadShape, dx: number, dy: number): CadShape {
  switch (shape.kind) {
    case 'rect':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'ellipse':
      return { ...shape, cx: shape.cx + dx, cy: shape.cy + dy };
    case 'polygon':
      return { ...shape, cx: shape.cx + dx, cy: shape.cy + dy };
    case 'line':
      return { ...shape, x1: shape.x1 + dx, y1: shape.y1 + dy, x2: shape.x2 + dx, y2: shape.y2 + dy };
    case 'path':
      return { ...shape, points: shape.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
    case 'text':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
    case 'image':
      return { ...shape, x: shape.x + dx, y: shape.y + dy };
  }
}

/** Figurerne som redigerbare stier. Tom liste, når figuren ikke har et omrids (billede, tekst uden omrids). */
export function convertToPaths(shape: CadShape): PathShape[] {
  if (shape.kind === 'image') return [];
  const polys = shapeToPolylines(shape).filter((p) => p.points.length >= 2);
  const groupId = shape.groupId ?? (polys.length > 1 ? uid() : undefined);
  return polys.map((poly, i) => {
    let points = poly.points;
    const first = points[0];
    const last = points[points.length - 1];
    if (poly.closed && points.length > 2 && Math.hypot(last.x - first.x, last.y - first.y) < 1e-6) {
      points = points.slice(0, -1);
    }
    return {
      id: i === 0 ? shape.id : uid(),
      name: polys.length > 1 ? `${shape.name} ${i + 1}` : shape.name,
      kind: 'path',
      layerId: shape.layerId,
      rotation: 0,
      ...(groupId && { groupId }),
      ...(shape.locked && { locked: true }),
      ...(shape.hidden && { hidden: true }),
      points,
      closed: poly.closed,
    };
  });
}

/** En gruppe er én enhed; rækkefølgen følger gruppens første figur. */
export function groupUnits(shapes: CadShape[]): CadShape[][] {
  const units: CadShape[][] = [];
  const groups = new Map<string, CadShape[]>();
  for (const s of shapes) {
    const unit = s.groupId ? groups.get(s.groupId) : undefined;
    if (unit) {
      unit.push(s);
      continue;
    }
    const fresh = [s];
    units.push(fresh);
    if (s.groupId) groups.set(s.groupId, fresh);
  }
  return units;
}

export function signedArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    a += p1.x * p2.y - p2.x * p1.y;
  }
  return a / 2;
}
