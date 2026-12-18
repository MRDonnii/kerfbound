import { CadShape, LayerConfig, LayerMode, Point } from './types';
import { uid } from './geometry';

export interface LbrnImportResult {
  shapes: CadShape[];
  layerPatches: Record<number, Partial<LayerConfig>>;
}

function parseTransformOrigin(el: Element): { tx: number; ty: number; sx: number; sy: number } {
  const xf = el.querySelector(':scope > XForm')?.textContent?.trim();
  if (!xf) return { tx: 0, ty: 0, sx: 1, sy: 1 };
  const parts = xf.split(/\s+/).map(Number);
  if (parts.length < 6 || parts.some((n) => !isFinite(n))) {
    return { tx: 0, ty: 0, sx: 1, sy: 1 };
  }
  const [a, b, c, d, tx, ty] = parts;
  return {
    tx,
    ty,
    sx: Math.hypot(a, b) || 1,
    sy: Math.hypot(c, d) || 1,
  };
}

/**
 * LightBurn (.lbrn2 / .lbrn) XML importer.
 * Imports Rect, Ellipse, Polygon, Path, and Text shapes plus CutSetting layers (C00-C29).
 */
export function parseLbrnToProject(xmlText: string): LbrnImportResult {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const shapes: CadShape[] = [];
  const layerPatches: Record<number, Partial<LayerConfig>> = {};

  // Parse CutSetting elements
  doc.querySelectorAll('CutSetting').forEach((cs) => {
    const idxEl = cs.querySelector(':scope > index');
    const idx = idxEl ? parseInt(idxEl.getAttribute('Value') || '0', 10) : 0;
    if (isNaN(idx) || idx < 0 || idx > 29) return;
    const type = (cs.getAttribute('type') || 'Cut').toLowerCase();
    const mode: LayerMode = type === 'scan' ? 'fill' : type === 'image' ? 'image' : 'line';
    const num = (tag: string, def: number) => {
      const el = cs.querySelector(`:scope > ${tag}`);
      const raw = el?.getAttribute('Value');
      return raw !== null && raw !== undefined ? parseFloat(raw) || def : def;
    };
    const nameEl = cs.querySelector(':scope > name');
    const speedRaw = num('speed', 10);
    // LightBurn stores speed in mm/s
    const speed = Math.round(speedRaw > 250 ? speedRaw : speedRaw * 60);
    layerPatches[idx] = {
      name: nameEl?.getAttribute('Value') || undefined,
      mode,
      speed: Math.max(10, speed),
      power: Math.max(0, Math.min(100, Math.round(num('maxPower', 50)))),
      passes: Math.max(1, Math.round(num('numPasses', 1))),
      lineInterval: num('interval', 0.15),
      airAssist: num('airAssist', 1) !== 0,
      output: num('doOutput', 1) !== 0,
    };
  });

  // Parse Shape elements (skip Group containers themselves, import their children)
  doc.querySelectorAll('Shape').forEach((el, idx) => {
    const type = el.getAttribute('Type') || '';
    if (type === 'Group' || type === 'Bitmap') return;
    const layerId = Math.max(0, Math.min(29, parseInt(el.getAttribute('CutIndex') || '0', 10) || 0));
    const { tx, ty, sx, sy } = parseTransformOrigin(el);

    if (type === 'Rect') {
      const w = (parseFloat(el.getAttribute('W') || '0') || 0) * sx;
      const h = (parseFloat(el.getAttribute('H') || '0') || 0) * sy;
      const cr = parseFloat(el.getAttribute('Cr') || '0') || 0;
      if (w > 0 && h > 0) {
        shapes.push({
          id: uid(),
          name: `LBRN Rektangel ${idx + 1}`,
          kind: 'rect',
          layerId,
          rotation: 0,
          x: tx - w / 2,
          y: ty - h / 2,
          width: w,
          height: h,
          cornerRadius: Math.max(0, cr),
        });
      }
    } else if (type === 'Ellipse') {
      const rx = (parseFloat(el.getAttribute('Rx') || '0') || 0) * sx;
      const ry = (parseFloat(el.getAttribute('Ry') || '0') || 0) * sy;
      if (rx > 0 && ry > 0) {
        shapes.push({
          id: uid(),
          name: `LBRN Ellipse ${idx + 1}`,
          kind: 'ellipse',
          layerId,
          rotation: 0,
          cx: tx,
          cy: ty,
          rx,
          ry,
        });
      }
    } else if (type === 'Polygon') {
      const sides = Math.max(3, parseInt(el.getAttribute('N') || '6', 10) || 6);
      const rx = (parseFloat(el.getAttribute('Rx') || '10') || 10) * sx;
      shapes.push({
        id: uid(),
        name: `LBRN Polygon ${idx + 1}`,
        kind: 'polygon',
        layerId,
        rotation: 0,
        cx: tx,
        cy: ty,
        radius: Math.max(1, rx),
        sides,
      });
    } else if (type === 'Text') {
      const str = el.getAttribute('Str') || '';
      const h = Math.max(4, (parseFloat(el.getAttribute('H') || '15') || 15) * sy);
      if (str.trim()) {
        shapes.push({
          id: uid(),
          name: `LBRN Tekst "${str.trim()}"`,
          kind: 'text',
          layerId,
          rotation: 0,
          x: tx,
          y: ty - h / 2,
          text: str.trim(),
          fontSize: h,
          fontFamily: el.getAttribute('Font')?.split(',')[0] || 'sans-serif',
          letterSpacing: 0,
        });
      }
    } else if (type === 'Path') {
      // LightBurn v2 compact VertList: "V<x> <y>..."
      const vertList = el.querySelector(':scope > VertList')?.textContent?.trim() || '';
      const pts: Point[] = [];
      if (vertList) {
        const matches = vertList.matchAll(/V([-+]?\d*\.?\d+)\s+([-+]?\d*\.?\d+)/g);
        for (const m of matches) {
          pts.push({ x: parseFloat(m[1]) + tx, y: parseFloat(m[2]) + ty });
        }
      }
      // Fallback: v1 <V vx="..." vy="..."/> elements
      if (pts.length === 0) {
        el.querySelectorAll(':scope > V').forEach((v) => {
          pts.push({
            x: (parseFloat(v.getAttribute('vx') || '0') || 0) + tx,
            y: (parseFloat(v.getAttribute('vy') || '0') || 0) + ty,
          });
        });
      }
      if (pts.length >= 2) {
        const primList = el.querySelector(':scope > PrimList')?.textContent || '';
        const closed = /Closed/i.test(primList) || el.getAttribute('Closed') === '1';
        shapes.push({
          id: uid(),
          name: `LBRN Sti ${idx + 1}`,
          kind: 'path',
          layerId,
          rotation: 0,
          points: pts,
          closed,
        });
      }
    }
  });

  return { shapes: normalizeOrigin(shapes), layerPatches };
}

/**
 * HPGL / PLT importer (SignMaster, VinylMaster, Flexi, CutStudio, CorelDraw).
 * Standard 40 HPGL units per mm.
 */
export function parseHpglToShapes(text: string, layerId: number): CadShape[] {
  const unitsPerMm = 40;
  const cmds = text.replace(/\r?\n/g, '').split(';');
  const shapes: CadShape[] = [];
  let cur: Point = { x: 0, y: 0 };
  let penDown = false;
  let rel = false;
  let currentPath: Point[] = [];

  const flush = () => {
    if (currentPath.length >= 2) {
      const first = currentPath[0];
      const last = currentPath[currentPath.length - 1];
      const closed = currentPath.length >= 3 && Math.hypot(first.x - last.x, first.y - last.y) < 0.2;
      shapes.push({
        id: uid(),
        name: `PLT Sti ${shapes.length + 1}`,
        kind: 'path',
        layerId,
        rotation: 0,
        points: closed ? currentPath.slice(0, -1) : currentPath,
        closed,
      });
    }
    currentPath = [];
  };

  for (const raw of cmds) {
    const c = raw.trim();
    if (c.length < 2) continue;
    const op = c.slice(0, 2).toUpperCase();
    const argStr = c.slice(2).trim();
    if (op === 'PA') rel = false;
    else if (op === 'PR') rel = true;
    else if (op === 'PU' || op === 'PD') {
      const isDown = op === 'PD';
      if (!isDown) flush();
      penDown = isDown;
      const nums = argStr.match(/[-+]?\d+(?:\.\d+)?/g)?.map(Number) || [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        const nx = (rel ? cur.x * unitsPerMm + nums[i] : nums[i]) / unitsPerMm;
        const ny = (rel ? cur.y * unitsPerMm + nums[i + 1] : nums[i + 1]) / unitsPerMm;
        if (penDown) {
          if (currentPath.length === 0) currentPath.push({ ...cur });
          currentPath.push({ x: nx, y: ny });
        }
        cur = { x: nx, y: ny };
      }
    }
  }
  flush();
  return normalizeOrigin(shapes);
}

/**
 * GRBL / LaserGRBL G-code importer (.gcode, .nc, .gc).
 * Extracts cutting/engraving G1/G2/G3 paths while laser is active (S>0 / M3 / M4).
 */
export function parseGcodeToShapes(text: string, layerId: number): CadShape[] {
  const shapes: CadShape[] = [];
  let x = 0;
  let y = 0;
  let abs = true;
  let laserOn = false;
  let powerS = 0;
  let currentPath: Point[] = [];

  const flush = () => {
    if (currentPath.length >= 2) {
      const first = currentPath[0];
      const last = currentPath[currentPath.length - 1];
      const closed = currentPath.length >= 3 && Math.hypot(first.x - last.x, first.y - last.y) < 0.25;
      shapes.push({
        id: uid(),
        name: `G-code Sti ${shapes.length + 1}`,
        kind: 'path',
        layerId,
        rotation: 0,
        points: closed ? currentPath.slice(0, -1) : currentPath,
        closed,
      });
    }
    currentPath = [];
  };

  const getWord = (line: string, letter: string): number | null => {
    const m = line.match(new RegExp(`${letter}([-+]?\\d*\\.?\\d+)`, 'i'));
    return m ? parseFloat(m[1]) : null;
  };

  for (const raw of text.split(/\r?\n/)) {
    const clean = raw.split(';')[0].replace(/\(.*?\)/g, '').trim().toUpperCase();
    if (!clean) continue;

    if (/\bG90\b/.test(clean)) abs = true;
    if (/\bG91\b/.test(clean)) abs = false;
    if (/\bM0?[34]\b/.test(clean)) laserOn = true;
    if (/\bM0?5\b/.test(clean)) {
      laserOn = false;
      powerS = 0;
      flush();
    }

    const sVal = getWord(clean, 'S');
    if (sVal !== null) powerS = sVal;

    const isG0 = /\bG0?0\b/.test(clean);
    const isG1 = /\bG0?[123]\b/.test(clean);
    const nx = getWord(clean, 'X');
    const ny = getWord(clean, 'Y');
    if (nx === null && ny === null) continue;

    const nextX = nx !== null ? (abs ? nx : x + nx) : x;
    const nextY = ny !== null ? (abs ? ny : y + ny) : y;

    if (isG0 || !laserOn || powerS <= 0) {
      flush();
    } else if (isG1) {
      if (currentPath.length === 0) currentPath.push({ x, y: -y });
      currentPath.push({ x: nextX, y: -nextY });
    }
    x = nextX;
    y = nextY;
  }
  flush();
  return normalizeOrigin(shapes);
}

function normalizeOrigin(shapes: CadShape[]): CadShape[] {
  if (shapes.length === 0) return shapes;
  let minX = Infinity;
  let minY = Infinity;
  const scan = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
  };
  for (const s of shapes) {
    if (s.kind === 'rect') scan(s.x, s.y);
    else if (s.kind === 'ellipse') scan(s.cx - s.rx, s.cy - s.ry);
    else if (s.kind === 'polygon') scan(s.cx - s.radius, s.cy - s.radius);
    else if (s.kind === 'line') {
      scan(s.x1, s.y1);
      scan(s.x2, s.y2);
    } else if (s.kind === 'path') s.points.forEach((p) => scan(p.x, p.y));
    else if (s.kind === 'text') scan(s.x, s.y);
  }
  if (!isFinite(minX) || !isFinite(minY)) return shapes;
  if (minX >= 0 && minY >= 0 && minX < 250 && minY < 250) return shapes;
  const dx = 20 - minX;
  const dy = 20 - minY;
  return shapes.map((s) => {
    if (s.kind === 'rect') return { ...s, x: s.x + dx, y: s.y + dy };
    if (s.kind === 'ellipse') return { ...s, cx: s.cx + dx, cy: s.cy + dy };
    if (s.kind === 'polygon') return { ...s, cx: s.cx + dx, cy: s.cy + dy };
    if (s.kind === 'line') return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy };
    if (s.kind === 'path') return { ...s, points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
    if (s.kind === 'text') return { ...s, x: s.x + dx, y: s.y + dy };
    return s;
  });
}
