import QRCode from 'qrcode';
import { CadShape, LaserJobOptions, PathShape, Point } from './types';
import { getSelectionBounds, moveShape, uid } from './geometry';

export interface MaterialTestParams {
  rows: number; // speed steps
  cols: number; // power steps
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
  originX: number;
  originY: number;
}

export interface FocusRampParams {
  lines: number;
  lengthMm: number;
  spacingMm: number;
  speed: number;
  power: number;
  originX: number;
  originY: number;
}

export function generateFocusRampGcode(
  p: FocusRampParams,
  options: LaserJobOptions
): string {
  const fmt = (n: number) => n.toFixed(3);
  const toM = (x: number, y: number) => ({
    x: p.originX + x,
    y: options.bedHeight - (p.originY + y),
  });
  const count = Math.max(3, Math.round(p.lines));
  const mid = Math.floor(count / 2);
  const sVal = Math.max(1, Math.round((Math.min(100, Math.max(1, p.power)) / 100) * options.maxS));
  const speed = Math.max(50, Math.round(p.speed));
  const laserCmd = options.useM4 ? 'M4' : 'M3';

  const lines: string[] = [
    '; Kerfbound Focus Ramp Test',
    `; ${count} parallel lines | length ${p.lengthMm}mm | spacing ${p.spacingMm}mm | ${speed} mm/min | ${p.power}% (S${sVal})`,
    'G21',
    'G90',
    'M5 S0',
  ];

  for (let i = 0; i < count; i++) {
    const x = i * p.spacingMm;
    const isCenter = i === mid;
    const extra = isCenter ? 10 : 0;
    const y0 = isCenter ? -5 : 0;
    const y1 = p.lengthMm + (isCenter ? 5 : 0);
    const a = toM(x, y0);
    const b = toM(x, y1);
    lines.push(`; Line ${i + 1}/${count}${isCenter ? ' (CENTER REF +' + extra + 'mm)' : ''}`);
    lines.push(`G0 X${fmt(a.x)} Y${fmt(a.y)}`);
    lines.push(`${laserCmd} S${sVal}`);
    lines.push(`G1 X${fmt(b.x)} Y${fmt(b.y)} F${speed}`);
    lines.push('M5 S0');
  }

  lines.push('G0 X0 Y0');
  return lines.join('\n');
}

export function generateFocusRampShapes(
  p: FocusRampParams,
  layerId: number
): CadShape[] {
  const count = Math.max(3, Math.round(p.lines));
  const mid = Math.floor(count / 2);
  const gid = uid();
  const shapes: CadShape[] = [];
  for (let i = 0; i < count; i++) {
    const x = p.originX + i * p.spacingMm;
    const isCenter = i === mid;
    shapes.push({
      id: uid(),
      name: isCenter ? `Fokus-ref #${i + 1} (midte)` : `Fokus-linje #${i + 1}`,
      kind: 'line',
      layerId,
      groupId: gid,
      rotation: 0,
      x1: x,
      y1: p.originY + (isCenter ? -5 : 0),
      x2: x,
      y2: p.originY + p.lengthMm + (isCenter ? 5 : 0),
    });
  }
  return shapes;
}

export function generateMaterialTestGcode(
  p: MaterialTestParams,
  options: LaserJobOptions
): string {
  const fmt = (n: number) => n.toFixed(3);
  const toM = (x: number, y: number) => ({
    x: p.originX + x,
    y: options.bedHeight - (p.originY + y),
  });
  const lines: string[] = [
    '; Kerfbound Material Test Grid',
    `; Speed ${p.minSpeed}..${p.maxSpeed} mm/min (${p.rows} rows) | Power ${p.minPower}..${p.maxPower}% (${p.cols} cols)`,
    'G21',
    'G90',
    'M5 S0',
  ];
  const laserCmd = options.useM4 ? 'M4' : 'M3';

  for (let r = 0; r < p.rows; r++) {
    const speed =
      p.rows === 1
        ? p.minSpeed
        : Math.round(p.minSpeed + ((p.maxSpeed - p.minSpeed) * r) / (p.rows - 1));
    for (let c = 0; c < p.cols; c++) {
      const power =
        p.cols === 1
          ? p.minPower
          : Math.round(p.minPower + ((p.maxPower - p.minPower) * c) / (p.cols - 1));
      const sVal = Math.max(1, Math.round((power / 100) * options.maxS));
      const x0 = c * (p.cellSize + p.gap);
      const y0 = r * (p.cellSize + p.gap);
      const x1 = x0 + p.cellSize;
      const y1 = y0 + p.cellSize;

      lines.push(`; Cell R${r + 1}C${c + 1}: ${speed} mm/min, ${power}% (S${sVal})`);
      if (p.mode === 'fill') {
        let dir = 0;
        for (let yy = y0; yy <= y1; yy += Math.max(0.08, p.lineInterval)) {
          const a = toM(dir % 2 === 0 ? x0 : x1, yy);
          const b = toM(dir % 2 === 0 ? x1 : x0, yy);
          lines.push(`G0 X${fmt(a.x)} Y${fmt(a.y)}`);
          lines.push(`${laserCmd} S${sVal}`);
          lines.push(`G1 X${fmt(b.x)} Y${fmt(b.y)} F${speed}`);
          lines.push('M5 S0');
          dir++;
        }
      } else {
        const c0 = toM(x0, y0);
        const c1 = toM(x1, y0);
        const c2 = toM(x1, y1);
        const c3 = toM(x0, y1);
        lines.push(`G0 X${fmt(c0.x)} Y${fmt(c0.y)}`);
        lines.push(`${laserCmd} S${sVal}`);
        lines.push(`G1 X${fmt(c1.x)} Y${fmt(c1.y)} F${speed}`);
        lines.push(`G1 X${fmt(c2.x)} Y${fmt(c2.y)} F${speed}`);
        lines.push(`G1 X${fmt(c3.x)} Y${fmt(c3.y)} F${speed}`);
        lines.push(`G1 X${fmt(c0.x)} Y${fmt(c0.y)} F${speed}`);
        lines.push('M5 S0');
      }
    }
  }

  if (p.cutBorder) {
    const pad = 4;
    const totalW = p.cols * p.cellSize + (p.cols - 1) * p.gap;
    const totalH = p.rows * p.cellSize + (p.rows - 1) * p.gap;
    const bS = Math.max(1, Math.round((p.borderPower / 100) * options.maxS));
    const b0 = toM(-pad, -pad);
    const b1 = toM(totalW + pad, -pad);
    const b2 = toM(totalW + pad, totalH + pad);
    const b3 = toM(-pad, totalH + pad);
    lines.push(`; Outer cut border`);
    lines.push(`G0 X${fmt(b0.x)} Y${fmt(b0.y)}`);
    lines.push(`${laserCmd} S${bS}`);
    lines.push(`G1 X${fmt(b1.x)} Y${fmt(b1.y)} F${p.borderSpeed}`);
    lines.push(`G1 X${fmt(b2.x)} Y${fmt(b2.y)} F${p.borderSpeed}`);
    lines.push(`G1 X${fmt(b3.x)} Y${fmt(b3.y)} F${p.borderSpeed}`);
    lines.push(`G1 X${fmt(b0.x)} Y${fmt(b0.y)} F${p.borderSpeed}`);
    lines.push('M5 S0');
  }

  lines.push('G0 X0 Y0');
  return lines.join('\n');
}

export function generateMaterialTestShapes(p: MaterialTestParams): CadShape[] {
  const shapes: CadShape[] = [];
  for (let r = 0; r < p.rows; r++) {
    for (let c = 0; c < p.cols; c++) {
      shapes.push({
        id: uid(),
        name: `Test R${r + 1}C${c + 1}`,
        kind: 'rect',
        layerId: Math.min(29, (r * p.cols + c) % 10),
        rotation: 0,
        x: p.originX + c * (p.cellSize + p.gap),
        y: p.originY + r * (p.cellSize + p.gap),
        width: p.cellSize,
        height: p.cellSize,
        cornerRadius: 0,
      });
    }
  }
  if (p.cutBorder) {
    const pad = 4;
    const totalW = p.cols * p.cellSize + (p.cols - 1) * p.gap;
    const totalH = p.rows * p.cellSize + (p.rows - 1) * p.gap;
    shapes.push({
      id: uid(),
      name: 'Materialetest Ramme',
      kind: 'rect',
      layerId: 0,
      rotation: 0,
      x: p.originX - pad,
      y: p.originY - pad,
      width: totalW + pad * 2,
      height: totalH + pad * 2,
      cornerRadius: 2,
    });
  }
  return shapes;
}

// Finger-joint Box Maker (generates 5 or 6 interlocking panels)
export interface BoxMakerParams {
  width: number;
  depth: number;
  height: number;
  thickness: number;
  fingerWidth: number;
  kerf: number;
  includeLid: boolean;
  layerId: number;
}

function fingerEdge(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  fingerW: number,
  outward: boolean,
  invert: boolean
): Point[] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  // Normal pointing outward (right-hand for clockwise panel)
  const nx = uy * (outward ? 1 : -1);
  const ny = -ux * (outward ? 1 : -1);

  let count = Math.max(3, Math.floor(len / Math.max(3, fingerW)));
  if (count % 2 === 0) count += 1;
  const step = len / count;

  const pts: Point[] = [];
  for (let i = 0; i < count; i++) {
    const raised = invert ? i % 2 === 1 : i % 2 === 0;
    const d0 = i * step;
    const d1 = (i + 1) * step;
    const off = raised ? thickness : 0;
    pts.push({ x: x0 + ux * d0 + nx * off, y: y0 + uy * d0 + ny * off });
    pts.push({ x: x0 + ux * d1 + nx * off, y: y0 + uy * d1 + ny * off });
  }
  return pts;
}

function makeBoxPanel(
  name: string,
  ox: number,
  oy: number,
  w: number,
  h: number,
  t: number,
  fw: number,
  edges: { top: boolean | null; right: boolean | null; bottom: boolean | null; left: boolean | null },
  layerId: number
): PathShape {
  const pts: Point[] = [];
  const pushEdge = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    invert: boolean | null
  ) => {
    if (invert === null) {
      pts.push({ x: x0, y: y0 }, { x: x1, y: y1 });
    } else {
      pts.push(...fingerEdge(x0, y0, x1, y1, t, fw, true, invert));
    }
  };
  pushEdge(ox, oy, ox + w, oy, edges.top);
  pushEdge(ox + w, oy, ox + w, oy + h, edges.right);
  pushEdge(ox + w, oy + h, ox, oy + h, edges.bottom);
  pushEdge(ox, oy + h, ox, oy, edges.left);

  return {
    id: uid(),
    name,
    kind: 'path',
    layerId,
    rotation: 0,
    points: pts,
    closed: true,
  };
}

export function generateFingerBox(p: BoxMakerParams): CadShape[] {
  const { width: W, depth: D, height: H, thickness: T, fingerWidth: FW, includeLid, layerId } = p;
  const gap = T * 2 + 8;
  const x0 = 20;
  const y0 = 20;

  const panels: CadShape[] = [
    makeBoxPanel('Kasse · Bund', x0, y0, W, D, T, FW, { top: false, right: false, bottom: false, left: false }, layerId),
    makeBoxPanel('Kasse · Forside', x0 + W + gap, y0, W, H, T, FW, { top: includeLid ? false : null, right: false, bottom: true, left: false }, layerId),
    makeBoxPanel('Kasse · Bagside', x0 + (W + gap) * 2, y0, W, H, T, FW, { top: includeLid ? false : null, right: false, bottom: true, left: false }, layerId),
    makeBoxPanel('Kasse · Venstre', x0, y0 + Math.max(D, H) + gap, D, H, T, FW, { top: includeLid ? false : null, right: true, bottom: true, left: true }, layerId),
    makeBoxPanel('Kasse · Højre', x0 + D + gap, y0 + Math.max(D, H) + gap, D, H, T, FW, { top: includeLid ? false : null, right: true, bottom: true, left: true }, layerId),
  ];

  if (includeLid) {
    panels.push(
      makeBoxPanel('Kasse · Låg', x0 + (D + gap) * 2, y0 + Math.max(D, H) + gap, W, D, T, FW, { top: true, right: true, bottom: true, left: true }, layerId)
    );
  }
  return panels;
}

// Grid / Array clone tool
export function generateGridArray(
  selected: CadShape[],
  rows: number,
  cols: number,
  gapX: number,
  gapY: number
): CadShape[] {
  const b = getSelectionBounds(selected);
  if (!b) return [];
  const stepX = b.width + gapX;
  const stepY = b.height + gapY;
  const created: CadShape[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c === 0) continue;
      for (const s of selected) {
        created.push(moveShape({ ...s, id: uid() }, c * stepX, r * stepY));
      }
    }
  }
  return created;
}

// Circular Array (copies selected objects evenly around a circle)
export function generateCircularArray(
  selected: CadShape[],
  count: number,
  radiusMm: number,
  rotateWithCircle: boolean
): CadShape[] {
  const b = getSelectionBounds(selected);
  if (!b || count < 2) return [];
  const cx = b.minX + b.width / 2;
  const cy = b.minY + b.height / 2 + radiusMm;
  const created: CadShape[] = [];
  for (let i = 1; i < count; i++) {
    const deg = (360 * i) / count;
    const rad = ((deg - 90) * Math.PI) / 180;
    const tx = cx + Math.cos(rad) * radiusMm;
    const ty = cy + Math.sin(rad) * radiusMm;
    const dx = tx - (b.minX + b.width / 2);
    const dy = ty - (b.minY + b.height / 2);
    for (const s of selected) {
      const moved = moveShape({ ...s, id: uid() }, dx, dy);
      created.push(rotateWithCircle ? { ...moved, rotation: (moved.rotation + deg) % 360 } : moved);
    }
  }
  return created;
}

// Quick Shape Library
export function createQuickShape(
  preset: 'star' | 'heart' | 'keychain' | 'shield' | 'arrow',
  cx: number,
  cy: number,
  layerId: number
): CadShape[] {
  if (preset === 'star') {
    const pts: Point[] = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 30 : 13;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    return [{ id: uid(), name: 'Stjerne', kind: 'path', layerId, rotation: 0, points: pts, closed: true }];
  }
  if (preset === 'heart') {
    const pts: Point[] = [];
    for (let i = 0; i < 48; i++) {
      const t = (i / 48) * Math.PI * 2;
      const x = 16 * Math.pow(Math.sin(t), 3);
      const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      pts.push({ x: cx + x * 1.8, y: cy + y * 1.8 });
    }
    return [{ id: uid(), name: 'Hjerte', kind: 'path', layerId, rotation: 0, points: pts, closed: true }];
  }
  if (preset === 'arrow') {
    const pts: Point[] = [
      { x: cx - 35, y: cy - 10 },
      { x: cx + 5, y: cy - 10 },
      { x: cx + 5, y: cy - 22 },
      { x: cx + 35, y: cy },
      { x: cx + 5, y: cy + 22 },
      { x: cx + 5, y: cy + 10 },
      { x: cx - 35, y: cy + 10 },
    ];
    return [{ id: uid(), name: 'Pil', kind: 'path', layerId, rotation: 0, points: pts, closed: true }];
  }
  if (preset === 'shield') {
    const pts: Point[] = [
      { x: cx - 25, y: cy - 30 },
      { x: cx + 25, y: cy - 30 },
      { x: cx + 25, y: cy + 2 },
      { x: cx + 16, y: cy + 20 },
      { x: cx, y: cy + 32 },
      { x: cx - 16, y: cy + 20 },
      { x: cx - 25, y: cy + 2 },
    ];
    return [{ id: uid(), name: 'Skjold', kind: 'path', layerId, rotation: 0, points: pts, closed: true }];
  }
  // Keychain (outer rounded tag + 4 mm hole)
  return [
    {
      id: uid(),
      name: 'Nøglering · Hul',
      kind: 'ellipse',
      layerId,
      rotation: 0,
      cx: cx - 22,
      cy,
      rx: 2.5,
      ry: 2.5,
    },
    {
      id: uid(),
      name: 'Nøglering · Ramme',
      kind: 'rect',
      layerId,
      rotation: 0,
      x: cx - 30,
      y: cy - 12,
      width: 60,
      height: 24,
      cornerRadius: 12,
    },
  ];
}

// Curved text along an arc (returns individual rotated text glyphs grouped together)
export function generateCurvedText(
  text: string,
  cx: number,
  cy: number,
  radius: number,
  fontSize: number,
  startAngleDeg: number,
  spreadDeg: number,
  layerId: number
): CadShape[] {
  const chars = Array.from(text);
  if (chars.length === 0) return [];
  const groupId = uid();
  const step = chars.length > 1 ? spreadDeg / (chars.length - 1) : 0;
  return chars.map((ch, idx) => {
    const deg = startAngleDeg - spreadDeg / 2 + idx * step;
    const rad = ((deg - 90) * Math.PI) / 180;
    const x = cx + Math.cos(rad) * radius - fontSize * 0.3;
    const y = cy + Math.sin(rad) * radius - fontSize * 0.5;
    return {
      id: uid(),
      name: `Buetekst "${ch}"`,
      kind: 'text',
      layerId,
      groupId,
      rotation: deg,
      x,
      y,
      text: ch,
      fontSize,
      fontFamily: 'sans-serif',
      letterSpacing: 0,
    };
  });
}

// Code 39 Barcode generator (clean vector bars for laser engraving or vinyl cutting)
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
};

export function generateBarcode(
  rawText: string,
  originX: number,
  originY: number,
  barHeight: number,
  narrowWidth: number,
  layerId: number
): CadShape[] {
  const clean = `*${rawText.toUpperCase().replace(/[^0-9A-Z.\- ]/g, '')}*`;
  const groupId = uid();
  const shapes: CadShape[] = [];
  let x = originX;
  const wide = narrowWidth * 2.5;

  for (const ch of clean) {
    const pattern = CODE39[ch];
    if (!pattern) continue;
    for (let i = 0; i < pattern.length; i++) {
      const w = pattern[i] === 'w' ? wide : narrowWidth;
      if (i % 2 === 0) {
        shapes.push({
          id: uid(),
          name: `Stregkode`,
          kind: 'rect',
          layerId,
          groupId,
          rotation: 0,
          x,
          y: originY,
          width: w,
          height: barHeight,
          cornerRadius: 0,
        });
      }
      x += w;
    }
    x += narrowWidth; // inter-character gap
  }
  return shapes;
}

// Vector QR Code generator (merges horizontal runs for super fast laser/vinyl cutting!)
export function generateQrCodeShapes(
  content: string,
  originX: number,
  originY: number,
  sizeMm: number,
  layerId: number
): CadShape[] {
  const qr = QRCode.create(content, { errorCorrectionLevel: 'M' });
  const count = qr.modules.size;
  const data = qr.modules.data;
  const cell = sizeMm / count;
  const gid = uid();
  const shapes: CadShape[] = [];

  for (let r = 0; r < count; r++) {
    let c = 0;
    while (c < count) {
      if (!data[r * count + c]) {
        c++;
        continue;
      }
      let end = c + 1;
      while (end < count && data[r * count + end]) end++;
      shapes.push({
        id: uid(),
        name: 'QR-kode',
        kind: 'rect',
        layerId,
        groupId: gid,
        rotation: 0,
        x: originX + c * cell,
        y: originY + r * cell,
        width: (end - c) * cell,
        height: cell,
        cornerRadius: 0,
      });
      c = end;
    }
  }
  return shapes;
}
