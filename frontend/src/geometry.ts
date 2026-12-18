import {
  Bounds,
  CadShape,
  ImageShape,
  LaserJobOptions,
  LayerConfig,
  OriginAnchor,
  PathShape,
  Point,
} from './types';
import { ditherToGrayscaleGrid, getLoadedImage } from './imaging';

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
      const w = Math.max(shape.fontSize * 0.6, shape.text.length * shape.fontSize * 0.62);
      return { x: shape.x + w / 2, y: shape.y + shape.fontSize / 2 };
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
      const segs = 6;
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
      const steps = 64;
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
    case 'text': {
      const w = Math.max(shape.fontSize * 0.6, shape.text.length * shape.fontSize * 0.62);
      const h = shape.fontSize;
      return [
        {
          points: rot([
            { x: shape.x, y: shape.y },
            { x: shape.x + w, y: shape.y },
            { x: shape.x + w, y: shape.y + h },
            { x: shape.x, y: shape.y + h },
          ]),
          closed: true,
        },
      ];
    }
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

export function getShapeBounds(shape: CadShape): Bounds {
  const polys = shapeToPolylines(shape);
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

export function scaleShapeFromBounds(
  shape: CadShape,
  oldBounds: Bounds,
  newBounds: Bounds
): CadShape {
  const sx = oldBounds.width > 0.001 ? newBounds.width / oldBounds.width : 1;
  const sy = oldBounds.height > 0.001 ? newBounds.height / oldBounds.height : 1;
  const mapX = (x: number) => newBounds.minX + (x - oldBounds.minX) * sx;
  const mapY = (y: number) => newBounds.minY + (y - oldBounds.minY) * sy;

  switch (shape.kind) {
    case 'rect':
      return {
        ...shape,
        x: mapX(shape.x),
        y: mapY(shape.y),
        width: Math.max(0.5, shape.width * sx),
        height: Math.max(0.5, shape.height * sy),
      };
    case 'ellipse':
      return {
        ...shape,
        cx: mapX(shape.cx),
        cy: mapY(shape.cy),
        rx: Math.max(0.5, shape.rx * sx),
        ry: Math.max(0.5, shape.ry * sy),
      };
    case 'polygon':
      return {
        ...shape,
        cx: mapX(shape.cx),
        cy: mapY(shape.cy),
        radius: Math.max(0.5, shape.radius * ((sx + sy) / 2)),
      };
    case 'line':
      return {
        ...shape,
        x1: mapX(shape.x1),
        y1: mapY(shape.y1),
        x2: mapX(shape.x2),
        y2: mapY(shape.y2),
      };
    case 'path':
      return {
        ...shape,
        points: shape.points.map((p) => ({ x: mapX(p.x), y: mapY(p.y) })),
      };
    case 'text':
      return {
        ...shape,
        x: mapX(shape.x),
        y: mapY(shape.y),
        fontSize: Math.max(2, shape.fontSize * sy),
      };
    case 'image':
      return {
        ...shape,
        x: mapX(shape.x),
        y: mapY(shape.y),
        width: Math.max(2, shape.width * sx),
        height: Math.max(2, shape.height * sy),
      };
  }
}

export function mirrorShape(shape: CadShape, axis: 'h' | 'v', pivot: Point): CadShape {
  const fx = (x: number) => (axis === 'h' ? pivot.x * 2 - x : x);
  const fy = (y: number) => (axis === 'v' ? pivot.y * 2 - y : y);
  const rot = axis === 'h' || axis === 'v' ? -shape.rotation : shape.rotation;
  switch (shape.kind) {
    case 'rect':
      return {
        ...shape,
        x: axis === 'h' ? pivot.x * 2 - (shape.x + shape.width) : shape.x,
        y: axis === 'v' ? pivot.y * 2 - (shape.y + shape.height) : shape.y,
        rotation: rot,
      };
    case 'ellipse':
      return { ...shape, cx: fx(shape.cx), cy: fy(shape.cy), rotation: rot };
    case 'polygon':
      return { ...shape, cx: fx(shape.cx), cy: fy(shape.cy), rotation: rot };
    case 'line':
      return { ...shape, x1: fx(shape.x1), y1: fy(shape.y1), x2: fx(shape.x2), y2: fy(shape.y2) };
    case 'path':
      return { ...shape, points: shape.points.map((p) => ({ x: fx(p.x), y: fy(p.y) })), rotation: rot };
    case 'text':
      return { ...shape, x: fx(shape.x), y: fy(shape.y), rotation: rot };
    case 'image':
      return {
        ...shape,
        x: axis === 'h' ? pivot.x * 2 - (shape.x + shape.width) : shape.x,
        y: axis === 'v' ? pivot.y * 2 - (shape.y + shape.height) : shape.y,
        rotation: rot,
      };
  }
}

export function convertToPath(shape: CadShape): PathShape {
  const poly = shapeToPolylines(shape)[0];
  return {
    id: shape.id,
    name: shape.name,
    kind: 'path',
    layerId: shape.layerId,
    rotation: 0,
    points: poly ? poly.points : [],
    closed: poly ? poly.closed : true,
  };
}

function signedArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    a += p1.x * p2.y - p2.x * p1.y;
  }
  return a / 2;
}

export function offsetPolyline(points: Point[], closed: boolean, distance: number): Point[] {
  if (points.length < 2 || Math.abs(distance) < 0.001) return points;
  const pts = closed && signedArea(points) < 0 ? [...points].reverse() : points;
  const n = pts.length;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const l1 = Math.hypot(v1x, v1y) || 1;
    const n1x = v1y / l1;
    const n1y = -v1x / l1;

    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l2 = Math.hypot(v2x, v2y) || 1;
    const n2x = v2y / l2;
    const n2y = -v2x / l2;

    if (!closed && i === 0) {
      out.push({ x: curr.x + n2x * distance, y: curr.y + n2y * distance });
      continue;
    }
    if (!closed && i === n - 1) {
      out.push({ x: curr.x + n1x * distance, y: curr.y + n1y * distance });
      continue;
    }

    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-4) {
      out.push({ x: curr.x + n1x * distance, y: curr.y + n1y * distance });
    } else {
      bx /= bl;
      by /= bl;
      const dot = Math.max(0.25, bx * n1x + by * n1y);
      const miter = Math.min(distance / dot, Math.abs(distance) * 3) * Math.sign(distance);
      out.push({ x: curr.x + bx * miter, y: curr.y + by * miter });
    }
  }
  return out;
}

export function createOffsetShape(shape: CadShape, distanceMm: number): PathShape {
  const poly = shapeToPolylines(shape)[0];
  const offsetPts = offsetPolyline(poly.points, poly.closed, distanceMm);
  return {
    id: uid(),
    name: `${shape.name} (Offset ${distanceMm > 0 ? '+' : ''}${distanceMm}mm)`,
    kind: 'path',
    layerId: shape.layerId,
    rotation: 0,
    points: offsetPts,
    closed: poly.closed,
  };
}

// Convex hull / outer weld approximation for combining selected shapes
export function createWeldShape(shapes: CadShape[], layerId: number): PathShape | null {
  const allPts: Point[] = [];
  for (const s of shapes) {
    for (const poly of shapeToPolylines(s)) {
      allPts.push(...poly.points);
    }
  }
  if (allPts.length < 3) return null;
  const sorted = [...allPts].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Point, a: Point, b: Point) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return {
    id: uid(),
    name: 'Svejset kontur',
    kind: 'path',
    layerId,
    rotation: 0,
    points: [...lower, ...upper],
    closed: true,
  };
}

// Parse SVG file into editable CAD shapes
export function parseSvgToShapes(svgText: string, layerId: number): CadShape[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const shapes: CadShape[] = [];

  const num = (el: Element, attr: string, def = 0) => {
    const v = el.getAttribute(attr);
    return v ? parseFloat(v) || def : def;
  };

  doc.querySelectorAll('rect').forEach((el, idx) => {
    const w = num(el, 'width');
    const h = num(el, 'height');
    if (w > 0 && h > 0) {
      shapes.push({
        id: uid(),
        name: `SVG Rektangel ${idx + 1}`,
        kind: 'rect',
        layerId,
        rotation: 0,
        x: num(el, 'x'),
        y: num(el, 'y'),
        width: w,
        height: h,
        cornerRadius: num(el, 'rx'),
      });
    }
  });

  doc.querySelectorAll('circle').forEach((el, idx) => {
    const r = num(el, 'r');
    if (r > 0) {
      shapes.push({
        id: uid(),
        name: `SVG Cirkel ${idx + 1}`,
        kind: 'ellipse',
        layerId,
        rotation: 0,
        cx: num(el, 'cx'),
        cy: num(el, 'cy'),
        rx: r,
        ry: r,
      });
    }
  });

  doc.querySelectorAll('ellipse').forEach((el, idx) => {
    const rx = num(el, 'rx');
    const ry = num(el, 'ry');
    if (rx > 0 && ry > 0) {
      shapes.push({
        id: uid(),
        name: `SVG Ellipse ${idx + 1}`,
        kind: 'ellipse',
        layerId,
        rotation: 0,
        cx: num(el, 'cx'),
        cy: num(el, 'cy'),
        rx,
        ry,
      });
    }
  });

  doc.querySelectorAll('line').forEach((el, idx) => {
    shapes.push({
      id: uid(),
      name: `SVG Linje ${idx + 1}`,
      kind: 'line',
      layerId,
      rotation: 0,
      x1: num(el, 'x1'),
      y1: num(el, 'y1'),
      x2: num(el, 'x2'),
      y2: num(el, 'y2'),
    });
  });

  doc.querySelectorAll('polygon, polyline').forEach((el, idx) => {
    const raw = (el.getAttribute('points') || '').trim();
    const nums = raw.split(/[\s,]+/).map(Number).filter((n) => !isNaN(n));
    const pts: Point[] = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
      pts.push({ x: nums[i], y: nums[i + 1] });
    }
    if (pts.length >= 2) {
      shapes.push({
        id: uid(),
        name: `SVG Sti ${idx + 1}`,
        kind: 'path',
        layerId,
        rotation: 0,
        points: pts,
        closed: el.tagName.toLowerCase() === 'polygon',
      });
    }
  });

  doc.querySelectorAll('path').forEach((el, idx) => {
    const d = el.getAttribute('d') || '';
    const subpaths = parseSvgPathD(d);
    subpaths.forEach((sp, sIdx) => {
      if (sp.points.length >= 2) {
        shapes.push({
          id: uid(),
          name: `SVG Sti ${idx + 1}${subpaths.length > 1 ? `.${sIdx + 1}` : ''}`,
          kind: 'path',
          layerId,
          rotation: 0,
          points: sp.points,
          closed: sp.closed,
        });
      }
    });
  });

  return shapes;
}

function parseSvgPathD(d: string): { points: Point[]; closed: boolean }[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];
  const result: { points: Point[]; closed: boolean }[] = [];
  let current: Point[] = [];
  let cx = 0, cy = 0, sx = 0, sy = 0;
  let i = 0;
  let cmd = '';

  const nextNum = () => parseFloat(tokens[i++] || '0') || 0;

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++];
    }
    switch (cmd) {
      case 'M':
      case 'm': {
        if (current.length >= 2) result.push({ points: current, closed: false });
        const x = nextNum();
        const y = nextNum();
        cx = cmd === 'm' ? cx + x : x;
        cy = cmd === 'm' ? cy + y : y;
        sx = cx;
        sy = cy;
        current = [{ x: cx, y: cy }];
        cmd = cmd === 'm' ? 'l' : 'L';
        break;
      }
      case 'L':
      case 'l': {
        const x = nextNum();
        const y = nextNum();
        cx = cmd === 'l' ? cx + x : x;
        cy = cmd === 'l' ? cy + y : y;
        current.push({ x: cx, y: cy });
        break;
      }
      case 'H':
      case 'h': {
        const x = nextNum();
        cx = cmd === 'h' ? cx + x : x;
        current.push({ x: cx, y: cy });
        break;
      }
      case 'V':
      case 'v': {
        const y = nextNum();
        cy = cmd === 'v' ? cy + y : y;
        current.push({ x: cx, y: cy });
        break;
      }
      case 'C':
      case 'c': {
        const rel = cmd === 'c';
        const x1 = (rel ? cx : 0) + nextNum();
        const y1 = (rel ? cy : 0) + nextNum();
        const x2 = (rel ? cx : 0) + nextNum();
        const y2 = (rel ? cy : 0) + nextNum();
        const x3 = (rel ? cx : 0) + nextNum();
        const y3 = (rel ? cy : 0) + nextNum();
        const x0 = cx, y0 = cy;
        for (let t = 1; t <= 10; t++) {
          const u = t / 10;
          const m = 1 - u;
          current.push({
            x: m * m * m * x0 + 3 * m * m * u * x1 + 3 * m * u * u * x2 + u * u * u * x3,
            y: m * m * m * y0 + 3 * m * m * u * y1 + 3 * m * u * u * y2 + u * u * u * y3,
          });
        }
        cx = x3;
        cy = y3;
        break;
      }
      case 'Q':
      case 'q': {
        const rel = cmd === 'q';
        const x1 = (rel ? cx : 0) + nextNum();
        const y1 = (rel ? cy : 0) + nextNum();
        const x2 = (rel ? cx : 0) + nextNum();
        const y2 = (rel ? cy : 0) + nextNum();
        const x0 = cx, y0 = cy;
        for (let t = 1; t <= 8; t++) {
          const u = t / 8;
          const m = 1 - u;
          current.push({
            x: m * m * x0 + 2 * m * u * x1 + u * u * x2,
            y: m * m * y0 + 2 * m * u * y1 + u * u * y2,
          });
        }
        cx = x2;
        cy = y2;
        break;
      }
      case 'Z':
      case 'z': {
        if (current.length >= 2) {
          result.push({ points: current, closed: true });
        }
        current = [];
        cx = sx;
        cy = sy;
        cmd = '';
        break;
      }
      default:
        i++;
        break;
    }
  }
  if (current.length >= 2) result.push({ points: current, closed: false });
  return result;
}

// Scanline Fill generator for closed polygons
function generateScanlineFill(
  points: Point[],
  interval: number,
  angleDeg: number
): [Point, Point][] {
  if (points.length < 3 || interval <= 0.02) return [];
  const rad = (-angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rot = (p: Point): Point => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c });
  const inv = (p: Point): Point => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c });

  const rPts = points.map(rot);
  let minY = Infinity, maxY = -Infinity;
  for (const p of rPts) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const segs: [Point, Point][] = [];
  let row = 0;
  for (let y = minY + interval / 2; y < maxY; y += interval) {
    const xs: number[] = [];
    for (let i = 0; i < rPts.length; i++) {
      const a = rPts[i];
      const b = rPts[(i + 1) % rPts.length];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
        const t = (y - a.y) / (b.y - a.y);
        xs.push(a.x + t * (b.x - a.x));
      }
    }
    xs.sort((a, b) => a - b);
    const pairs: [number, number][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 0.02) pairs.push([xs[i], xs[i + 1]]);
    }
    if (row % 2 === 1) pairs.reverse();
    for (const [x1, x2] of pairs) {
      const p1 = inv({ x: row % 2 === 1 ? x2 : x1, y });
      const p2 = inv({ x: row % 2 === 1 ? x1 : x2, y });
      segs.push([p1, p2]);
    }
    row++;
  }
  return segs;
}

export interface PreviewSegment {
  from: Point;
  to: Point;
  cut: boolean;
  color: string;
  speed: number;
  power: number;
}

export interface GcodeResult {
  gcode: string;
  segments: PreviewSegment[];
  estimatedSeconds: number;
  cutDistanceMm: number;
  travelDistanceMm: number;
}

export function getOriginPoint(bounds: Bounds, anchor: OriginAnchor): Point {
  const x =
    anchor.endsWith('l') ? bounds.minX : anchor.endsWith('c') ? bounds.minX + bounds.width / 2 : bounds.maxX;
  const y =
    anchor.startsWith('t') ? bounds.minY : anchor.startsWith('m') ? bounds.minY + bounds.height / 2 : bounds.maxY;
  return { x, y };
}

function emitRasterImage(
  shape: ImageShape,
  layer: LayerConfig,
  options: LaserJobOptions,
  toMachine: (p: Point) => Point,
  lines: string[],
  segments: PreviewSegment[],
  state: { cur: Point; cutDist: number; travelDist: number; estSec: number }
) {
  const img = getLoadedImage(shape.dataUrl);
  if (!img) return;
  const dpi = Math.max(50, Math.min(318, shape.dpi || 200));
  const stepMm = 25.4 / dpi;
  const cols = Math.max(4, Math.round(shape.width / stepMm));
  const rows = Math.max(4, Math.round(shape.height / stepMm));
  const grid = ditherToGrayscaleGrid(img, cols, rows, shape);

  const speed = Math.max(100, layer.speed);
  const maxS = Math.round((layer.power / 100) * options.maxS);
  const overscanMm = Math.max(0, (shape.width * (layer.overscan || 0)) / 100);
  const laserCmd = options.useM4 ? 'M4' : 'M3';
  const fmt = (n: number) => n.toFixed(3);

  lines.push(`; Raster billede: ${shape.name} (${cols}x${rows} px @ ${dpi} DPI, ${shape.dither})`);

  for (let r = 0; r < rows; r++) {
    // Trim blank margins on this scanline
    let first = -1;
    let last = -1;
    for (let c = 0; c < cols; c++) {
      if (grid[r * cols + c] > 4) {
        if (first === -1) first = c;
        last = c;
      }
    }
    if (first === -1) continue;

    const rtl = r % 2 === 1;
    const y = shape.y + (r + 0.5) * stepMm;
    const xStart = shape.x + (rtl ? (last + 1) * stepMm : first * stepMm);
    const xLead = rtl ? xStart + overscanMm : xStart - overscanMm;
    const pLead = { x: xLead, y };
    const mLead = toMachine(pLead);

    state.travelDist += Math.hypot(pLead.x - state.cur.x, pLead.y - state.cur.y);
    state.estSec += (Math.hypot(pLead.x - state.cur.x, pLead.y - state.cur.y) / 6000) * 60;
    lines.push(`G0 X${fmt(mLead.x)} Y${fmt(mLead.y)}`);
    lines.push(`${laserCmd} S0`);
    state.cur = pLead;

    // Emit contiguous runs of identical power along the row
    let c = rtl ? last : first;
    const stepC = rtl ? -1 : 1;
    const endC = rtl ? first - 1 : last + 1;

    while (c !== endC) {
      const dark = grid[r * cols + c];
      const s = dark <= 4 ? 0 : Math.max(1, Math.round((dark / 255) * maxS));
      let runEnd = c + stepC;
      while (runEnd !== endC) {
        const d2 = grid[r * cols + runEnd];
        const s2 = d2 <= 4 ? 0 : Math.max(1, Math.round((d2 / 255) * maxS));
        if (Math.abs(s2 - s) > 12) break;
        runEnd += stepC;
      }
      const xTo = shape.x + (rtl ? (runEnd + 1) * stepMm : runEnd * stepMm);
      const pTo = { x: xTo, y };
      const mTo = toMachine(pTo);
      const dist = Math.abs(pTo.x - state.cur.x);
      if (s > 0) state.cutDist += dist;
      else state.travelDist += dist;
      state.estSec += (dist / speed) * 60;
      if (r % 3 === 0 && s > 0) {
        segments.push({
          from: { ...state.cur },
          to: pTo,
          cut: true,
          color: layer.color,
          speed,
          power: (s / options.maxS) * 100,
        });
      }
      lines.push(`G1 X${fmt(mTo.x)} S${s} F${Math.round(speed)}`);
      state.cur = pTo;
      c = runEnd;
    }

    if (overscanMm > 0) {
      const xTrail = rtl ? state.cur.x - overscanMm : state.cur.x + overscanMm;
      const mTrail = toMachine({ x: xTrail, y });
      lines.push(`G1 X${fmt(mTrail.x)} S0 F${Math.round(speed)}`);
      state.cur = { x: xTrail, y };
    }
    lines.push('M5 S0');
  }
}

function emitLineWithTabs(
  pts: Point[],
  closed: boolean,
  layer: LayerConfig,
  sVal: number,
  speed: number,
  laserCmd: string,
  toMachine: (p: Point) => Point,
  lines: string[],
  segments: PreviewSegment[],
  state: { cur: Point; cutDist: number; travelDist: number; estSec: number }
) {
  const fmt = (n: number) => n.toFixed(3);
  const loopPts = closed ? [...pts, pts[0]] : pts;
  const first = loopPts[0];
  const mFirst = toMachine(first);
  const dTravel = Math.hypot(first.x - state.cur.x, first.y - state.cur.y);
  state.travelDist += dTravel;
  state.estSec += (dTravel / 6000) * 60;
  segments.push({ from: { ...state.cur }, to: first, cut: false, color: layer.color, speed: 6000, power: 0 });
  lines.push(`G0 X${fmt(mFirst.x)} Y${fmt(mFirst.y)}`);

  const useTabs = layer.tabsEnabled && layer.tabSpacing > 2 && layer.tabSize > 0.1;
  let distAcc = 0;
  let prev = first;

  if (!useTabs) {
    lines.push(`${laserCmd} S${sVal}`);
    for (let i = 1; i < loopPts.length; i++) {
      const p = loopPts[i];
      const mp = toMachine(p);
      const d = Math.hypot(p.x - prev.x, p.y - prev.y);
      state.cutDist += d;
      state.estSec += (d / speed) * 60;
      segments.push({ from: prev, to: p, cut: true, color: layer.color, speed, power: layer.power });
      lines.push(`G1 X${fmt(mp.x)} Y${fmt(mp.y)} F${Math.round(speed)}`);
      prev = p;
    }
    lines.push('M5 S0');
    state.cur = prev;
    return;
  }

  // With Tabs/Bridges: periodically lift power to S0 for tabSize mm every tabSpacing mm
  const cycle = layer.tabSpacing + layer.tabSize;
  for (let i = 1; i < loopPts.length; i++) {
    const p = loopPts[i];
    const segLen = Math.hypot(p.x - prev.x, p.y - prev.y);
    if (segLen < 0.001) continue;
    let walked = 0;
    while (walked < segLen - 0.001) {
      const phase = (distAcc + walked) % cycle;
      const inTab = phase >= layer.tabSpacing;
      const remainInPhase = inTab ? cycle - phase : layer.tabSpacing - phase;
      const step = Math.min(segLen - walked, Math.max(0.05, remainInPhase));
      const t0 = walked / segLen;
      const t1 = (walked + step) / segLen;
      const p0 = { x: prev.x + (p.x - prev.x) * t0, y: prev.y + (p.y - prev.y) * t0 };
      const p1 = { x: prev.x + (p.x - prev.x) * t1, y: prev.y + (p.y - prev.y) * t1 };
      const m1 = toMachine(p1);
      lines.push(inTab ? `G1 X${fmt(m1.x)} Y${fmt(m1.y)} S0 F${Math.round(speed)}` : `${laserCmd} S${sVal}\nG1 X${fmt(m1.x)} Y${fmt(m1.y)} F${Math.round(speed)}`);
      segments.push({
        from: p0,
        to: p1,
        cut: !inTab,
        color: layer.color,
        speed,
        power: inTab ? 0 : layer.power,
      });
      if (!inTab) state.cutDist += step;
      else state.travelDist += step;
      state.estSec += (step / speed) * 60;
      walked += step;
    }
    distAcc += segLen;
    prev = p;
  }
  lines.push('M5 S0');
  state.cur = prev;
}

export function generateLaserGcode(
  shapes: CadShape[],
  layers: Record<number, LayerConfig>,
  options: LaserJobOptions
): GcodeResult {
  const visibleShapes = shapes.filter((s) => !s.hidden && layers[s.layerId]?.output);
  const bounds = getSelectionBounds(visibleShapes);
  const lines: string[] = [
    '; Kerfbound Studio v2 G-code',
    'G21 ; mm',
    options.startFrom === 'current' ? 'G91 ; relative/current' : 'G90 ; absolute',
    'M5 S0',
  ];

  const segments: PreviewSegment[] = [];
  if (!bounds) {
    return { gcode: lines.join('\n'), segments, estimatedSeconds: 0, cutDistanceMm: 0, travelDistanceMm: 0 };
  }

  const origin =
    options.startFrom === 'absolute'
      ? { x: 0, y: 0 }
      : getOriginPoint(bounds, options.originAnchor);

  const rotaryScale =
    options.rotaryEnabled && options.rotaryRollerMm && options.rotaryObjectMm
      ? options.rotaryRollerMm / Math.max(1, options.rotaryObjectMm)
      : 1;
  const fmt = (n: number) => n.toFixed(3);
  const toMachine = (p: Point): Point => ({
    x: p.x - origin.x,
    y:
      (options.startFrom === 'absolute' ? options.bedHeight - p.y : -(p.y - origin.y)) *
      rotaryScale,
  });

  const layerIds = Array.from(new Set(visibleShapes.map((s) => s.layerId))).sort((a, b) => {
    const oa = layers[a]?.order ?? a;
    const ob = layers[b]?.order ?? b;
    return oa === ob ? a - b : oa - ob;
  });
  const state = { cur: { x: 0, y: 0 }, cutDist: 0, travelDist: 0, estSec: 0 };
  const laserCmd = options.useM4 ? 'M4' : 'M3';

  for (const lid of layerIds) {
    const baseLayer = layers[lid];
    if (!baseLayer || !baseLayer.output) continue;
    const rawShapes = visibleShapes.filter((s) => s.layerId === lid);

    // Path optimization: smaller inner shapes first, then nearest-neighbor TSP
    const areaOf = (s: CadShape) => {
      const b = getShapeBounds(s);
      return b.width * b.height;
    };
    const medianArea =
      rawShapes.length > 1
        ? [...rawShapes].map(areaOf).sort((a, b) => a - b)[Math.floor(rawShapes.length / 2)]
        : Infinity;

    const tspOrder = (bucket: CadShape[], startPos: Point): CadShape[] => {
      const rem = [...bucket];
      const ordered: CadShape[] = [];
      let pos = startPos;
      while (rem.length > 0) {
        let bestIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < rem.length; i++) {
          const b = getShapeBounds(rem[i]);
          const d = Math.hypot(b.minX - pos.x, b.minY - pos.y);
          if (d < bestD) {
            bestD = d;
            bestIdx = i;
          }
        }
        const picked = rem.splice(bestIdx, 1)[0];
        ordered.push(picked);
        const pb = getShapeBounds(picked);
        pos = { x: pb.minX, y: pb.minY };
      }
      return ordered;
    };

    const inner = rawShapes.filter((s) => areaOf(s) < medianArea);
    const outer = rawShapes.filter((s) => areaOf(s) >= medianArea);
    const sortedShapes = [...tspOrder(inner, state.cur), ...tspOrder(outer, state.cur)];

    // Build list of operations: primary layer + any LightBurn-style sub-layers
    const ops: LayerConfig[] = [
      baseLayer,
      ...(baseLayer.subLayers || []).map((sub, idx) => ({
        ...baseLayer,
        name: `${baseLayer.name} (Trin ${idx + 2})`,
        mode: sub.mode,
        speed: sub.speed,
        power: sub.power,
        passes: sub.passes,
        lineInterval: sub.lineInterval,
        fillAngle: sub.fillAngle,
        overscan: sub.overscan,
        kerf: sub.kerf,
        airAssist: sub.airAssist,
      })),
    ];

    for (const layer of ops) {
      const sVal = Math.round((layer.power / 100) * options.maxS);
      const speed = Math.max(10, layer.speed);

      lines.push(`; --- Lag ${layer.code} (${layer.name}) | ${layer.mode} | ${speed} mm/min | ${layer.power}% ---`);
      if (layer.airAssist) lines.push('M8 ; Air Assist ON');

      for (let pass = 0; pass < Math.max(1, layer.passes); pass++) {
        if (pass > 0 && layer.zStep !== 0) {
          lines.push(`G91\nG0 Z${fmt(-layer.zStep)}\nG90`);
        }

        for (const shape of sortedShapes) {
          if (shape.kind === 'image') {
            emitRasterImage(shape, layer, options, toMachine, lines, segments, state);
            continue;
          }

          const polylines = shapeToPolylines(shape);
          for (const poly of polylines) {
            const pts =
              layer.kerf !== 0 ? offsetPolyline(poly.points, poly.closed, layer.kerf) : poly.points;
            if (pts.length < 2) continue;

            if (layer.mode === 'offset-fill' && poly.closed) {
              const interval = Math.max(0.08, layer.lineInterval || 0.15);
              let ring = pts;
              const b = getShapeBounds(shape);
              const maxRings = Math.min(80, Math.ceil(Math.min(b.width, b.height) / (2 * interval)));
              for (let rIdx = 0; rIdx < maxRings; rIdx++) {
                if (ring.length < 3) break;
                emitLineWithTabs(ring, true, { ...layer, tabsEnabled: false }, sVal, speed, laserCmd, toMachine, lines, segments, state);
                const nextRing = offsetPolyline(ring, true, -interval);
                if (Math.abs(signedArea(nextRing)) < 0.25 || signedArea(nextRing) * signedArea(ring) <= 0) {
                  break;
                }
                ring = nextRing;
              }
            } else if (layer.mode === 'fill' && poly.closed) {
              const fillSegs = generateScanlineFill(pts, layer.lineInterval, layer.fillAngle);
              const overscanMm = Math.max(0, (layer.overscan / 100) * 40);
              for (const [a, b] of fillSegs) {
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const len = Math.hypot(dx, dy) || 1;
                const ux = dx / len;
                const uy = dy / len;
                const leadIn = overscanMm > 0 ? { x: a.x - ux * overscanMm, y: a.y - uy * overscanMm } : a;
                const leadOut = overscanMm > 0 ? { x: b.x + ux * overscanMm, y: b.y + uy * overscanMm } : b;

                const mLeadIn = toMachine(leadIn);
                const ma = toMachine(a);
                const mb = toMachine(b);
                const mLeadOut = toMachine(leadOut);

                const dTravel = Math.hypot(leadIn.x - state.cur.x, leadIn.y - state.cur.y);
                state.travelDist += dTravel;
                state.estSec += (dTravel / 6000) * 60;
                segments.push({ from: { ...state.cur }, to: leadIn, cut: false, color: layer.color, speed: 6000, power: 0 });
                lines.push(`G0 X${fmt(mLeadIn.x)} Y${fmt(mLeadIn.y)}`);

                if (overscanMm > 0) {
                  lines.push(`${laserCmd} S0`);
                  lines.push(`G1 X${fmt(ma.x)} Y${fmt(ma.y)} F${Math.round(speed)}`);
                }

                const dCut = Math.hypot(b.x - a.x, b.y - a.y);
                state.cutDist += dCut;
                state.estSec += (dCut / speed) * 60;
                segments.push({ from: a, to: b, cut: true, color: layer.color, speed, power: layer.power });
                lines.push(`${laserCmd} S${sVal}`);
                lines.push(`G1 X${fmt(mb.x)} Y${fmt(mb.y)} F${Math.round(speed)}`);

                if (overscanMm > 0) {
                  lines.push(`G1 X${fmt(mLeadOut.x)} Y${fmt(mLeadOut.y)} S0 F${Math.round(speed)}`);
                }
                lines.push('M5 S0');
                state.cur = leadOut;
              }
            } else {
              emitLineWithTabs(pts, poly.closed, layer, sVal, speed, laserCmd, toMachine, lines, segments, state);
            }
          }
        }
      }
      if (layer.airAssist) lines.push('M9 ; Air Assist OFF');
    }
  }

  lines.push('M5 S0');
  if (options.returnToOrigin) {
    lines.push('G0 X0 Y0');
  }

  return {
    gcode: lines.join('\n'),
    segments,
    estimatedSeconds: state.estSec,
    cutDistanceMm: state.cutDist,
    travelDistanceMm: state.travelDist,
  };
}

export function generateFrameGcode(
  shapes: CadShape[],
  options: LaserJobOptions,
  firePercent = 0
): string {
  const b = getSelectionBounds(shapes.filter((s) => !s.hidden));
  if (!b) return '';
  const fmt = (n: number) => n.toFixed(3);
  const toMachine = (p: Point): Point => ({
    x: p.x,
    y: options.bedHeight - p.y,
  });
  const corners = [
    toMachine({ x: b.minX, y: b.minY }),
    toMachine({ x: b.maxX, y: b.minY }),
    toMachine({ x: b.maxX, y: b.maxY }),
    toMachine({ x: b.minX, y: b.maxY }),
    toMachine({ x: b.minX, y: b.minY }),
  ];
  const sVal = firePercent > 0 ? Math.max(1, Math.round((Math.min(5, firePercent) / 100) * options.maxS)) : 0;
  const lines = [
    '; Kerfbound Frame',
    'G21',
    'G90',
    'M5 S0',
    `G0 X${fmt(corners[0].x)} Y${fmt(corners[0].y)}`,
    sVal > 0 ? `M3 S${sVal}` : 'M5 S0',
    ...corners.slice(1).map((c) => `G1 X${fmt(c.x)} Y${fmt(c.y)} F3000`),
    'M5 S0',
  ];
  return lines.join('\n');
}

export function exportShapesToSvg(
  shapes: CadShape[],
  mirrorX: boolean,
  weedingHorizontal = false,
  weedingVertical = false
): string {
  const filtered = shapes.filter((s) => !s.hidden && s.kind !== 'image');
  const bounds = getSelectionBounds(filtered);
  if (!bounds) return '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"></svg>';
  const w = Math.max(1, bounds.width);
  const h = Math.max(1, bounds.height);
  const pathEls: string[] = [];
  for (const s of filtered) {
    for (const poly of shapeToPolylines(s)) {
      if (poly.points.length < 2) continue;
      const d =
        poly.points
          .map((p, idx) => {
            const x = mirrorX ? bounds.maxX - p.x : p.x - bounds.minX;
            const y = p.y - bounds.minY;
            return `${idx === 0 ? 'M' : 'L'}${x.toFixed(3)} ${y.toFixed(3)}`;
          })
          .join(' ') + (poly.closed ? ' Z' : '');
      pathEls.push(`<path d="${d}" fill="none" stroke="#000" stroke-width="0.2"/>`);
    }
  }
  if (weedingHorizontal && h > 30) {
    const midY = (h / 2).toFixed(3);
    pathEls.push(`<path d="M0 ${midY} L${w.toFixed(3)} ${midY}" fill="none" stroke="#000" stroke-width="0.2"/>`);
  }
  if (weedingVertical && w > 30) {
    const midX = (w / 2).toFixed(3);
    pathEls.push(`<path d="M${midX} 0 L${midX} ${h.toFixed(3)}" fill="none" stroke="#000" stroke-width="0.2"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}mm" height="${h.toFixed(3)}mm" viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">${pathEls.join('')}</svg>`;
}

// Export vector shapes as clean ASCII DXF (LWPOLYLINE entities in mm)
export function exportShapesToDxf(shapes: CadShape[]): string {
  const filtered = shapes.filter((s) => !s.hidden && s.kind !== 'image');
  const lines: string[] = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$INSUNITS',
    '70', '4', // millimeters
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
  ];

  for (const s of filtered) {
    for (const poly of shapeToPolylines(s)) {
      if (poly.points.length < 2) continue;
      lines.push(
        '0', 'LWPOLYLINE',
        '8', `L${s.layerId}`,
        '90', String(poly.points.length),
        '70', poly.closed ? '1' : '0'
      );
      for (const p of poly.points) {
        lines.push('10', p.x.toFixed(3), '20', (-p.y).toFixed(3));
      }
    }
  }

  lines.push('0', 'ENDSEC', '0', 'EOF');
  return lines.join('\n') + '\n';
}

// Generate raw HPGL representation of a VinylPreviewResult for inspection/download
export function generateVinylHpgl(result: VinylPreviewResult): string {
  const unitsPerMm = 40; // standard HPGL 1016 DPI / 40 units per mm
  const lines: string[] = ['IN;', 'PU0,0;'];
  for (const seg of result.segments) {
    const x = Math.round(seg.to.x * unitsPerMm);
    const y = Math.round(seg.to.y * unitsPerMm);
    lines.push(`${seg.cut ? 'PD' : 'PU'}${x},${y};`);
  }
  lines.push('PU0,0;');
  return lines.join('\n') + '\n';
}

// SignMaster-style Test Cut (15x15 mm square with inner triangle to test blade depth & offset)
export function generateTestCutSvg(): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="15mm" height="15mm" viewBox="0 0 15 15">
    <path d="M0 0 L15 0 L15 15 L0 15 Z" fill="none" stroke="#000" stroke-width="0.2"/>
    <path d="M7.5 2.5 L12.5 12.5 L2.5 12.5 Z" fill="none" stroke="#000" stroke-width="0.2"/>
  </svg>`;
}

// Shelf-based Auto-Nesting for Vinyl roll (packs all shapes tightly inside maxWidthMm)
export function autoNestShapes(shapes: CadShape[], maxWidthMm: number, gapMm = 4): CadShape[] {
  const margin = 5;
  const usableW = Math.max(20, maxWidthMm - margin * 2);

  // Group shapes by groupId so grouped items stay together
  const groups: CadShape[][] = [];
  const seenGroups = new Set<string>();
  for (const s of shapes) {
    if (s.groupId) {
      if (seenGroups.has(s.groupId)) continue;
      seenGroups.add(s.groupId);
      groups.push(shapes.filter((x) => x.groupId === s.groupId));
    } else {
      groups.push([s]);
    }
  }

  // Sort tallest first for optimal shelf packing, with optional 90° rotation to save roll height
  const measured = groups
    .map((items) => {
      let useItems = items;
      let b = getSelectionBounds(items);
      if (b && items.length === 1 && b.height > b.width * 1.15 && b.height <= usableW && items[0].kind !== 'image') {
        const rotated = { ...items[0], rotation: ((items[0].rotation || 0) + 90) % 360 };
        const rb = getSelectionBounds([rotated]);
        if (rb && rb.height < b.height && rb.width <= usableW) {
          useItems = [rotated];
          b = rb;
        }
      }
      return { items: useItems, b };
    })
    .filter((g): g is { items: CadShape[]; b: Bounds } => g.b !== null)
    .sort((a, b) => b.b.height - a.b.height);

  let curX = margin;
  let curY = margin;
  let shelfH = 0;
  const out: CadShape[] = [];

  for (const g of measured) {
    if (curX > margin && curX + g.b.width > margin + usableW) {
      curX = margin;
      curY += shelfH + gapMm;
      shelfH = 0;
    }
    const dx = curX - g.b.minX;
    const dy = curY - g.b.minY;
    for (const item of g.items) {
      out.push(moveShape(item, dx, dy));
    }
    curX += g.b.width + gapMm;
    shelfH = Math.max(shelfH, g.b.height);
  }
  return out;
}

export interface VinylPreviewSegment {
  from: Point;
  to: Point;
  cut: boolean;
  kind: 'contour' | 'weed-box' | 'weed-line' | 'travel';
}

export interface VinylPreviewResult {
  segments: VinylPreviewSegment[];
  widthMm: number;
  heightMm: number;
  cutDistanceMm: number;
  travelDistanceMm: number;
  penLifts: number;
  estimatedSeconds: number;
}

// Simulates the exact Megacut HPGL cutting sequence (copies, columns, mirror, inside-first, overcut, weeding box & lines)
export function generateVinylPreview(
  shapes: CadShape[],
  config: {
    copies: number;
    columns: number;
    spacing: number;
    weed: number;
    overcut: number;
    insideFirst: boolean;
    returnToOrigin: boolean;
    mirrorX: boolean;
    weedingLines?: boolean;
    weedingVertical?: boolean;
  }
): VinylPreviewResult {
  const filtered = shapes.filter((s) => !s.hidden && s.kind !== 'image');
  const bounds = getSelectionBounds(filtered);
  if (!bounds) {
    return {
      segments: [],
      widthMm: 100,
      heightMm: 100,
      cutDistanceMm: 0,
      travelDistanceMm: 0,
      penLifts: 0,
      estimatedSeconds: 0,
    };
  }

  // Extract base polylines normalized to (0,0)
  let basePolys: { points: Point[]; closed: boolean; area: number }[] = [];
  for (const s of filtered) {
    for (const poly of shapeToPolylines(s)) {
      if (poly.points.length < 2) continue;
      const pts = poly.points.map((p) => ({
        x: config.mirrorX ? bounds.maxX - p.x : p.x - bounds.minX,
        y: p.y - bounds.minY,
      }));
      basePolys.push({ points: pts, closed: poly.closed, area: Math.abs(signedArea(pts)) });
    }
  }

  if (config.insideFirst) {
    basePolys.sort((a, b) => a.area - b.area);
  }

  const cols = Math.max(1, config.columns);
  const copies = Math.max(1, config.copies);
  const rows = Math.ceil(copies / cols);
  const weed = Math.max(0, config.weed);
  const spacing = Math.max(0, config.spacing);
  const totalW = cols * bounds.width + Math.max(0, cols - 1) * spacing + weed * 2;
  const totalH = rows * bounds.height + Math.max(0, rows - 1) * spacing + weed * 2;

  const segments: VinylPreviewSegment[] = [];
  let cur: Point = { x: 0, y: 0 };
  let cutDist = 0;
  let travelDist = 0;
  let penLifts = 0;

  const moveTravel = (to: Point) => {
    const d = Math.hypot(to.x - cur.x, to.y - cur.y);
    if (d > 0.05) {
      segments.push({ from: { ...cur }, to: { ...to }, cut: false, kind: 'travel' });
      travelDist += d;
      penLifts++;
    }
    cur = { ...to };
  };

  const cutLine = (to: Point, kind: 'contour' | 'weed-box' | 'weed-line') => {
    const d = Math.hypot(to.x - cur.x, to.y - cur.y);
    if (d > 0.01) {
      segments.push({ from: { ...cur }, to: { ...to }, cut: true, kind });
      cutDist += d;
    }
    cur = { ...to };
  };

  // Cut all copies
  for (let i = 0; i < copies; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const ox = weed + c * (bounds.width + spacing);
    const oy = weed + r * (bounds.height + spacing);

    for (const poly of basePolys) {
      const first = { x: ox + poly.points[0].x, y: oy + poly.points[0].y };
      moveTravel(first);
      for (let k = 1; k < poly.points.length; k++) {
        cutLine({ x: ox + poly.points[k].x, y: oy + poly.points[k].y }, 'contour');
      }
      if (poly.closed) {
        cutLine(first, 'contour');
        // Simulate blade overcut along first segment
        if (config.overcut > 0.02 && poly.points.length >= 2) {
          const p1 = { x: ox + poly.points[1].x, y: oy + poly.points[1].y };
          const segLen = Math.hypot(p1.x - first.x, p1.y - first.y);
          if (segLen > 0.05) {
            const t = Math.min(0.5, config.overcut / segLen);
            cutLine(
              { x: first.x + (p1.x - first.x) * t, y: first.y + (p1.y - first.y) * t },
              'contour'
            );
          }
        }
      }
    }
  }

  // Power-Weeding helper lines
  if (config.weedingLines && totalH > 30) {
    const yMid = totalH / 2;
    moveTravel({ x: 0, y: yMid });
    cutLine({ x: totalW, y: yMid }, 'weed-line');
  }
  if (config.weedingVertical && totalW > 30) {
    const xMid = totalW / 2;
    moveTravel({ x: xMid, y: 0 });
    cutLine({ x: xMid, y: totalH }, 'weed-line');
  }

  // Outer weeding box
  if (weed > 0) {
    moveTravel({ x: 0, y: 0 });
    cutLine({ x: totalW, y: 0 }, 'weed-box');
    cutLine({ x: totalW, y: totalH }, 'weed-box');
    cutLine({ x: 0, y: totalH }, 'weed-box');
    cutLine({ x: 0, y: 0 }, 'weed-box');
  }

  if (config.returnToOrigin) {
    moveTravel({ x: 0, y: 0 });
  }

  // Typical Megacut speed ~120 mm/s cutting, ~250 mm/s travel, 0.18s per pen lift
  const estimatedSeconds = cutDist / 120 + travelDist / 250 + penLifts * 0.18;

  return {
    segments,
    widthMm: totalW,
    heightMm: totalH,
    cutDistanceMm: cutDist,
    travelDistanceMm: travelDist,
    penLifts,
    estimatedSeconds,
  };
}

// Print & Cut registration corner marks (4 L-shaped marks around selection)
export function generateRegistrationMarks(bounds: Bounds, layerId: number): PathShape[] {
  const pad = 8;
  const arm = 10;
  const x0 = bounds.minX - pad;
  const y0 = bounds.minY - pad;
  const x1 = bounds.maxX + pad;
  const y1 = bounds.maxY + pad;
  const gid = uid();
  const corners: [string, Point[]][] = [
    ['Reg. mærke NV', [{ x: x0, y: y0 + arm }, { x: x0, y: y0 }, { x: x0 + arm, y: y0 }]],
    ['Reg. mærke NØ', [{ x: x1 - arm, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y0 + arm }]],
    ['Reg. mærke SØ', [{ x: x1, y: y1 - arm }, { x: x1, y: y1 }, { x: x1 - arm, y: y1 }]],
    ['Reg. mærke SV', [{ x: x0 + arm, y: y1 }, { x: x0, y: y1 }, { x: x0, y: y1 - arm }]],
  ];
  return corners.map(([name, points]) => ({
    id: uid(),
    name,
    kind: 'path',
    layerId,
    groupId: gid,
    rotation: 0,
    points,
    closed: false,
  }));
}

// Distribute 3+ selected shapes evenly horizontally or vertically
export function distributeShapes(
  shapes: CadShape[],
  selectedIds: string[],
  axis: 'h' | 'v'
): CadShape[] {
  const sel = shapes
    .filter((s) => selectedIds.includes(s.id))
    .map((s) => ({ s, b: getShapeBounds(s) }));
  if (sel.length < 3) return shapes;
  sel.sort((a, b) => (axis === 'h' ? a.b.minX - b.b.minX : a.b.minY - b.b.minY));

  const first = sel[0].b;
  const last = sel[sel.length - 1].b;
  const span =
    axis === 'h'
      ? last.minX - first.minX
      : last.minY - first.minY;
  const step = span / (sel.length - 1);

  const offsets = new Map<string, { dx: number; dy: number }>();
  sel.forEach((item, idx) => {
    if (idx === 0 || idx === sel.length - 1) return;
    if (axis === 'h') {
      offsets.set(item.s.id, { dx: first.minX + idx * step - item.b.minX, dy: 0 });
    } else {
      offsets.set(item.s.id, { dx: 0, dy: first.minY + idx * step - item.b.minY });
    }
  });

  return shapes.map((s) => {
    const off = offsets.get(s.id);
    return off ? moveShape(s, off.dx, off.dy) : s;
  });
}

// Tiling helper: adds tile cut-boundary guide lines when design exceeds rollWidthMm
export function generateTileGuides(bounds: Bounds, rollWidthMm: number, overlapMm = 10, layerId = 30): PathShape[] {
  const effective = Math.max(20, rollWidthMm - overlapMm);
  if (bounds.width <= rollWidthMm) return [];
  const tiles = Math.ceil(bounds.width / effective);
  const gid = uid();
  const guides: PathShape[] = [];
  for (let t = 1; t < tiles; t++) {
    const x = bounds.minX + t * effective;
    guides.push({
      id: uid(),
      name: `Bane-deling ${t} (${overlapMm} mm overlap)`,
      kind: 'path',
      layerId,
      groupId: gid,
      rotation: 0,
      points: [
        { x, y: bounds.minY - 5 },
        { x, y: bounds.maxY + 5 },
      ],
      closed: false,
    });
  }
  return guides;
}

// SignMaster Multi-Outline (e.g., +2mm inner sticker border + +5mm outer die-cut border)
export function createMultiOutline(shapes: CadShape[], distancesMm: number[], layerId: number): PathShape[] {
  const out: PathShape[] = [];
  for (const dist of distancesMm) {
    for (const s of shapes) {
      out.push({
        ...createOffsetShape(s, dist),
        layerId,
        name: `${s.name} (Kontur +${dist}mm)`,
      });
    }
  }
  return out;
}

// SignMaster Block Shadow (creates an offset drop-shadow duplicate behind selected shapes)
export function createBlockShadow(shapes: CadShape[], dxMm: number, dyMm: number, layerId: number): CadShape[] {
  const gid = uid();
  return shapes.map((s) => ({
    ...moveShape(convertToPath(s), dxMm, dyMm),
    id: uid(),
    name: `${s.name} (Skygge)`,
    layerId,
    groupId: gid,
  }));
}

// Slots & Tabs material thickness adjuster (scales segments matching oldThicknessMm to newThicknessMm)
export function adjustSlotThickness(
  shapes: CadShape[],
  oldThicknessMm: number,
  newThicknessMm: number,
  toleranceMm = 0.25
): { shapes: CadShape[]; adjustedCount: number } {
  const delta = newThicknessMm - oldThicknessMm;
  let adjustedCount = 0;
  const next = shapes.map((s) => {
    if (s.kind !== 'path' || s.points.length < 4) return s;
    const pts = s.points.map((p) => ({ ...p }));
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (Math.abs(len - oldThicknessMm) <= toleranceMm) {
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        a.x -= (ux * delta) / 2;
        a.y -= (uy * delta) / 2;
        b.x += (ux * delta) / 2;
        b.y += (uy * delta) / 2;
        adjustedCount++;
      }
    }
    return { ...s, points: pts };
  });
  return { shapes: next, adjustedCount };
}
