import { CadShape, Point } from './types';
import { uid } from './geometry';

// Lightweight ASCII DXF parser supporting LINE, CIRCLE, ARC, LWPOLYLINE, POLYLINE
export function parseDxfToShapes(dxfText: string, layerId: number): CadShape[] {
  const rawLines = dxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < rawLines.length; i += 2) {
    const code = parseInt(rawLines[i].trim(), 10);
    if (!isNaN(code)) {
      pairs.push([code, rawLines[i + 1].trim()]);
    }
  }

  const shapes: CadShape[] = [];
  let inEntities = false;
  let i = 0;

  while (i < pairs.length) {
    const [code, val] = pairs[i];
    if (code === 2 && val === 'ENTITIES') {
      inEntities = true;
      i++;
      continue;
    }
    if (inEntities && code === 0 && val === 'ENDSEC') {
      break;
    }
    if (!inEntities || code !== 0) {
      i++;
      continue;
    }

    const entityType = val;
    i++;
    const props: [number, string][] = [];
    while (i < pairs.length && pairs[i][0] !== 0) {
      props.push(pairs[i]);
      i++;
    }

    const num = (c: number, def = 0) => {
      const found = props.find(([k]) => k === c);
      return found ? parseFloat(found[1]) || def : def;
    };

    if (entityType === 'LINE') {
      shapes.push({
        id: uid(),
        name: 'DXF Linje',
        kind: 'line',
        layerId,
        rotation: 0,
        x1: num(10),
        y1: -num(20),
        x2: num(11),
        y2: -num(21),
      });
    } else if (entityType === 'CIRCLE') {
      const r = num(40);
      if (r > 0) {
        shapes.push({
          id: uid(),
          name: 'DXF Cirkel',
          kind: 'ellipse',
          layerId,
          rotation: 0,
          cx: num(10),
          cy: -num(20),
          rx: r,
          ry: r,
        });
      }
    } else if (entityType === 'ARC') {
      const cx = num(10);
      const cy = -num(20);
      const r = num(40);
      const a0 = num(50);
      let a1 = num(51);
      if (a1 <= a0) a1 += 360;
      const steps = Math.max(8, Math.round(((a1 - a0) / 360) * 48));
      const pts: Point[] = [];
      for (let s = 0; s <= steps; s++) {
        const deg = a0 + ((a1 - a0) * s) / steps;
        const rad = (-deg * Math.PI) / 180;
        pts.push({ x: cx + Math.cos(rad) * r, y: cy + Math.sin(rad) * r });
      }
      if (pts.length >= 2) {
        shapes.push({
          id: uid(),
          name: 'DXF Bue',
          kind: 'path',
          layerId,
          rotation: 0,
          points: pts,
          closed: false,
        });
      }
    } else if (entityType === 'LWPOLYLINE') {
      const closed = (num(70) & 1) === 1;
      const pts: Point[] = [];
      let curX: number | null = null;
      for (const [c, v] of props) {
        if (c === 10) curX = parseFloat(v) || 0;
        if (c === 20 && curX !== null) {
          pts.push({ x: curX, y: -(parseFloat(v) || 0) });
          curX = null;
        }
      }
      if (pts.length >= 2) {
        shapes.push({
          id: uid(),
          name: 'DXF Polylinje',
          kind: 'path',
          layerId,
          rotation: 0,
          points: pts,
          closed,
        });
      }
    }
  }

  // Normalize so minX/minY starts at (20, 20)
  if (shapes.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    const scanPt = (x: number, y: number) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
    };
    for (const s of shapes) {
      if (s.kind === 'line') {
        scanPt(s.x1, s.y1);
        scanPt(s.x2, s.y2);
      } else if (s.kind === 'ellipse') {
        scanPt(s.cx - s.rx, s.cy - s.ry);
      } else if (s.kind === 'path') {
        s.points.forEach((p) => scanPt(p.x, p.y));
      }
    }
    if (isFinite(minX) && isFinite(minY)) {
      const dx = 20 - minX;
      const dy = 20 - minY;
      return shapes.map((s) => {
        if (s.kind === 'line') return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy };
        if (s.kind === 'ellipse') return { ...s, cx: s.cx + dx, cy: s.cy + dy };
        if (s.kind === 'path') return { ...s, points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
        return s;
      });
    }
  }

  return shapes;
}
