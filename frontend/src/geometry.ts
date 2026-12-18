import {
  Bounds,
  CadShape,
  LaserJobOptions,
  LayerConfig,
  OriginAnchor,
  PathShape,
  Point,
} from './types';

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

  const fmt = (n: number) => n.toFixed(3);
  const toMachine = (p: Point): Point => ({
    x: p.x - origin.x,
    y: options.startFrom === 'absolute' ? options.bedHeight - p.y : -(p.y - origin.y),
  });

  // Group shapes by layer id in order
  const layerIds = Array.from(new Set(visibleShapes.map((s) => s.layerId))).sort((a, b) => a - b);
  let cur: Point = { x: 0, y: 0 };
  let cutDist = 0;
  let travelDist = 0;
  let estSec = 0;
  const laserCmd = options.useM4 ? 'M4' : 'M3';

  for (const lid of layerIds) {
    const layer = layers[lid];
    if (!layer || !layer.output) continue;
    const layerShapes = visibleShapes.filter((s) => s.layerId === lid);
    const sVal = Math.round((layer.power / 100) * options.maxS);
    const speed = Math.max(10, layer.speed);

    lines.push(`; --- Lag ${layer.code} (${layer.name}) | ${layer.mode} | ${speed} mm/min | ${layer.power}% ---`);
    if (layer.airAssist) lines.push('M8 ; Air Assist ON');

    for (let pass = 0; pass < Math.max(1, layer.passes); pass++) {
      if (pass > 0 && layer.zStep !== 0) {
        lines.push(`G91\nG0 Z${fmt(-layer.zStep)}\nG90`);
      }

      for (const shape of layerShapes) {
        const polylines = shapeToPolylines(shape);
        for (const poly of polylines) {
          const pts =
            layer.kerf !== 0 ? offsetPolyline(poly.points, poly.closed, layer.kerf) : poly.points;
          if (pts.length < 2) continue;

          if (layer.mode === 'fill' && poly.closed) {
            const fillSegs = generateScanlineFill(pts, layer.lineInterval, layer.fillAngle);
            for (const [a, b] of fillSegs) {
              const ma = toMachine(a);
              const mb = toMachine(b);
              const dTravel = Math.hypot(ma.x - cur.x, ma.y - cur.y);
              travelDist += dTravel;
              estSec += (dTravel / 6000) * 60;
              segments.push({ from: { ...cur }, to: a, cut: false, color: layer.color, speed: 6000, power: 0 });
              lines.push(`G0 X${fmt(ma.x)} Y${fmt(ma.y)}`);

              const dCut = Math.hypot(mb.x - ma.x, mb.y - ma.y);
              cutDist += dCut;
              estSec += (dCut / speed) * 60;
              segments.push({ from: a, to: b, cut: true, color: layer.color, speed, power: layer.power });
              lines.push(`${laserCmd} S${sVal}`);
              lines.push(`G1 X${fmt(mb.x)} Y${fmt(mb.y)} F${Math.round(speed)}`);
              lines.push('M5 S0');
              cur = b;
            }
          } else {
            const first = pts[0];
            const mFirst = toMachine(first);
            const dTravel = Math.hypot(mFirst.x - cur.x, mFirst.y - cur.y);
            travelDist += dTravel;
            estSec += (dTravel / 6000) * 60;
            segments.push({ from: { ...cur }, to: first, cut: false, color: layer.color, speed: 6000, power: 0 });
            lines.push(`G0 X${fmt(mFirst.x)} Y${fmt(mFirst.y)}`);
            lines.push(`${laserCmd} S${sVal}`);

            let prev = first;
            const loopPts = poly.closed ? [...pts.slice(1), pts[0]] : pts.slice(1);
            for (const p of loopPts) {
              const mp = toMachine(p);
              const dCut = Math.hypot(p.x - prev.x, p.y - prev.y);
              cutDist += dCut;
              estSec += (dCut / speed) * 60;
              segments.push({ from: prev, to: p, cut: true, color: layer.color, speed, power: layer.power });
              lines.push(`G1 X${fmt(mp.x)} Y${fmt(mp.y)} F${Math.round(speed)}`);
              prev = p;
            }
            lines.push('M5 S0');
            cur = prev;
          }
        }
      }
    }
    if (layer.airAssist) lines.push('M9 ; Air Assist OFF');
  }

  lines.push('M5 S0');
  if (options.returnToOrigin) {
    lines.push('G0 X0 Y0');
  }

  return {
    gcode: lines.join('\n'),
    segments,
    estimatedSeconds: estSec,
    cutDistanceMm: cutDist,
    travelDistanceMm: travelDist,
  };
}

export function exportShapesToSvg(shapes: CadShape[], mirrorX: boolean): string {
  const bounds = getSelectionBounds(shapes);
  if (!bounds) return '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"></svg>';
  const w = Math.max(1, bounds.width);
  const h = Math.max(1, bounds.height);
  const pathEls: string[] = [];
  for (const s of shapes) {
    if (s.hidden) continue;
    for (const poly of shapeToPolylines(s)) {
      if (poly.points.length < 2) continue;
      const d = poly.points
        .map((p, idx) => {
          const x = mirrorX ? bounds.maxX - p.x : p.x - bounds.minX;
          const y = p.y - bounds.minY;
          return `${idx === 0 ? 'M' : 'L'}${x.toFixed(3)} ${y.toFixed(3)}`;
        })
        .join(' ') + (poly.closed ? ' Z' : '');
      pathEls.push(`<path d="${d}" fill="none" stroke="#000" stroke-width="0.2"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w.toFixed(3)}mm" height="${h.toFixed(3)}mm" viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}">${pathEls.join('')}</svg>`;
}
