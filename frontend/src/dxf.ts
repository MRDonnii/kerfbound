// DXF-import (ASCII). DXF har y opad; på tegnefladen vendes aksen omkring bordets højde.
import type { CadShape, Point } from './types';
import { uid } from './geometry/shapes';
import {
  apply, arcPoints, Budget, danish, ellipseShape, ImportError, layerForColor, layerFromName, Mat, mul,
  ParseCtx, ParsedFile, pathShape, plural, Rgb, rotate, scale, TOL, translate,
} from './importGeom';

interface Rec { type: string; codes: [number, string][] }
interface Layer { aci: number; rgb: Rgb | null; off: boolean }
interface Block { x: number; y: number; items: Entity[] }
/** vertices bruges kun af den gamle POLYLINE, hvor punkterne står i egne poster. */
interface Entity extends Rec { vertices: Rec[] }

const UNITS: Record<number, number> = { 1: 25.4, 2: 304.8, 3: 1609344, 4: 1, 5: 10, 6: 1000, 7: 1e6, 8: 25.4e-6, 9: 0.0254, 10: 914.4, 11: 1e-7, 12: 1e-6, 13: 0.001, 14: 100, 15: 10000, 16: 100000 };
const SKIP_NAMES: Record<string, string> = { TEXT: 'tekst', MTEXT: 'tekst', ATTRIB: 'tekst', ATTDEF: 'tekst', HATCH: 'skravering', DIMENSION: 'målsætning', LEADER: 'henvisning', MLEADER: 'henvisning', SOLID: 'udfyldt flade', TRACE: 'udfyldt flade', '3DFACE': '3D-flade', '3DSOLID': '3D-legeme', REGION: 'flade', IMAGE: 'billede', POINT: 'punkt', MESH: '3D-net' };

const value = (r: Rec, code: number): string | undefined => r.codes.find((c) => c[0] === code)?.[1];
function num(r: Rec, code: number, def = 0): number {
  const v = parseFloat(value(r, code) ?? '');
  return Number.isFinite(v) ? v : def;
}
const all = (r: Rec, code: number): number[] => r.codes.filter((c) => c[0] === code).map((c) => parseFloat(c[1]) || 0);

/** AutoCADs farvenumre (ACI). Nr. 7 tegnes sort/hvid. */
export function aciColor(i: number): Rgb {
  const basic: Rgb[] = [[0, 0, 0], [255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], [0, 0, 0], [128, 128, 128], [192, 192, 192]];
  if (i >= 0 && i < 10) return basic[i];
  if (i >= 250) {
    const g = [51, 91, 132, 173, 214, 255][Math.min(5, i - 250)];
    return [g, g, g];
  }
  const hue = Math.floor((i - 10) / 10) * 15;
  const v = [255, 189, 129, 104, 79][Math.floor(((i - 10) % 10) / 2)];
  const min = i % 2 ? v / 2 : 0;
  const channel = (n: number) => {
    const k = (n + hue / 60) % 6;
    return Math.round(v - (v - min) * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [channel(5), channel(3), channel(1)];
}

function records(text: string): { recs: Rec[]; comments: string[]; complete: boolean } {
  if (text.startsWith('AutoCAD Binary DXF')) throw new ImportError('Det er en binær DXF. Gem den som ASCII-DXF i tegneprogrammet.');
  const lines = text.split(/\r\n|\r|\n/);
  const recs: Rec[] = [];
  const comments: string[] = [];
  let cur: Rec | null = null;
  let complete = false;
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  for (; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim() || NaN);
    if (!Number.isInteger(code)) {
      if (!lines[i].trim()) break;
      throw new ImportError('DXF-filen er beskadiget eller ikke en DXF-fil.');
    }
    const v = lines[i + 1].trim();
    if (code === 999) comments.push(v);
    else if (code === 0) {
      cur = { type: v.toUpperCase(), codes: [] };
      recs.push(cur);
      if (cur.type === 'EOF') complete = true;
    } else cur?.codes.push([code, v]);
  }
  if (!recs.length) throw new ImportError('DXF-filen er tom eller beskadiget.');
  return { recs, comments, complete };
}

/** Bue mellem to polylinjepunkter: bulge er tan(vinklen/4), positiv mod uret. */
function bulgePoints(m: Mat, a: Point, b: Point, bulge: number, out: Point[]) {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (Math.abs(bulge) < 1e-9 || d < 1e-9) {
    out.push(apply(m, b.x, b.y));
    return;
  }
  const sweep = 4 * Math.atan(bulge);
  const h = d / 2 / Math.tan(sweep / 2);
  const cx = (a.x + b.x) / 2 - ((b.y - a.y) / d) * h;
  const cy = (a.y + b.y) / 2 + ((b.x - a.x) / d) * h;
  const r = Math.hypot(a.x - cx, a.y - cy);
  arcPoints(m, cx, cy, r, r, 0, Math.atan2(a.y - cy, a.x - cx), sweep, out);
  out[out.length - 1] = apply(m, b.x, b.y);
}

function splinePoints(m: Mat, e: Rec): Point[] {
  const degree = Math.max(1, Math.round(num(e, 71, 3)));
  const xs = all(e, 10), ys = all(e, 20), knots = all(e, 40), weights = all(e, 41);
  const ctrl = xs.map((x, i) => ({ ...apply(m, x, ys[i] ?? 0), w: weights.length === xs.length ? weights[i] : 1 }));
  const n = ctrl.length;
  if (n <= degree || knots.length !== n + degree + 1) return fitPoints(m, e);
  const at = (u: number, span: number): Point => {
    const d = [];
    for (let j = 0; j <= degree; j++) {
      const c = ctrl[span - degree + j];
      d.push({ x: c.x * c.w, y: c.y * c.w, w: c.w });
    }
    for (let r = 1; r <= degree; r++) {
      for (let j = degree; j >= r; j--) {
        const lo = knots[span - degree + j], hi = knots[span + 1 + j - r];
        const t = hi > lo ? (u - lo) / (hi - lo) : 0;
        d[j] = { x: (1 - t) * d[j - 1].x + t * d[j].x, y: (1 - t) * d[j - 1].y + t * d[j].y, w: (1 - t) * d[j - 1].w + t * d[j].w };
      }
    }
    return { x: d[degree].x / d[degree].w, y: d[degree].y / d[degree].w };
  };
  const out: Point[] = [];
  const off = (p: Point, a: Point, b: Point) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    return len < 1e-9 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len;
  };
  const divide = (span: number, u0: number, p0: Point, u1: number, p1: Point, depth: number) => {
    const mid = (u0 + u1) / 2, pm = at(mid, span);
    const flat = [pm, at((u0 + mid) / 2, span), at((mid + u1) / 2, span)].every((p) => off(p, p0, p1) <= TOL);
    if (flat || depth >= 14) {
      out.push(p1);
      return;
    }
    divide(span, u0, p0, mid, pm, depth + 1);
    divide(span, mid, pm, u1, p1, depth + 1);
  };
  for (let span = degree; span < n; span++) {
    const a = knots[span], b = knots[span + 1];
    if (!(b > a)) continue;
    if (!out.length) out.push(at(a, span));
    for (let i = 0; i < 4; i++) {
      const u0 = a + ((b - a) * i) / 4, u1 = a + ((b - a) * (i + 1)) / 4;
      divide(span, u0, at(u0, span), u1, at(u1, span), 0);
    }
  }
  return out;
}

/** Splines uden kontrolpunkter: en blød kurve gennem punkterne (Catmull-Rom). */
function fitPoints(m: Mat, e: Rec): Point[] {
  const xs = all(e, 11), ys = all(e, 21);
  const p = xs.map((x, i) => apply(m, x, ys[i] ?? 0));
  if (p.length < 3) return p;
  const closed = (num(e, 70) & 1) === 1;
  const get = (i: number) => (closed ? p[(i + p.length) % p.length] : p[Math.max(0, Math.min(p.length - 1, i))]);
  const out = [p[0]];
  for (let i = 0; i < (closed ? p.length : p.length - 1); i++) {
    const a = get(i - 1), b = get(i), c = get(i + 1), d = get(i + 2);
    for (let s = 1; s <= 24; s++) {
      const t = s / 24, t2 = t * t, t3 = t2 * t;
      const f = (k: 'x' | 'y') => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3);
      out.push({ x: f('x'), y: f('y') });
    }
  }
  return out;
}

export function parseDxf(text: string, ctx: ParseCtx): ParsedFile {
  const { recs, comments, complete } = records(text);
  const layers = new Map<string, Layer>();
  const blocks = new Map<string, Block>();
  const entities: Entity[] = [];
  let insunits = 0;
  let measurement = 1;
  let section = '';
  let block: Block | null = null;
  let polyline: Entity | null = null;

  for (const r of recs) {
    if (r.type === 'SECTION') {
      section = value(r, 2) ?? '';
      if (section === 'HEADER') {
        r.codes.forEach(([code, v], i) => {
          if (code !== 9) return;
          if (v === '$INSUNITS') insunits = parseInt(r.codes[i + 1]?.[1] ?? '0', 10) || 0;
          if (v === '$MEASUREMENT') measurement = parseInt(r.codes[i + 1]?.[1] ?? '1', 10);
        });
      }
    } else if (r.type === 'ENDSEC') section = '';
    else if (section === 'TABLES' && r.type === 'LAYER') {
      const aci = num(r, 62, 7);
      const tc = value(r, 420) !== undefined ? num(r, 420) : null;
      layers.set(value(r, 2) ?? '0', {
        aci: Math.abs(aci),
        rgb: tc === null ? null : [(tc >> 16) & 255, (tc >> 8) & 255, tc & 255],
        off: aci < 0 || (num(r, 70) & 1) === 1,
      });
    } else if (section === 'BLOCKS' || section === 'ENTITIES') {
      if (r.type === 'BLOCK') {
        block = { x: num(r, 10), y: num(r, 20), items: [] };
        blocks.set(value(r, 2) ?? '', block);
      } else if (r.type === 'ENDBLK') block = null;
      else if (r.type === 'VERTEX' && polyline) polyline.vertices.push(r);
      else if (r.type === 'SEQEND') polyline = null;
      else {
        const e: Entity = { ...r, vertices: [] };
        polyline = r.type === 'POLYLINE' ? e : null;
        if (section === 'ENTITIES') entities.push(e);
        else block?.items.push(e);
      }
    }
  }

  const messages: string[] = [];
  let unit = UNITS[insunits];
  if (!unit) {
    unit = 1;
    messages.push(`Filen angiver ingen måleenhed, så målene er læst som mm${measurement === 0 ? ' (filen er lavet med engelske mål, så kontrollér størrelsen)' : ''}.`);
  } else if (unit !== 1) messages.push(`Målene er regnet om til mm (1 enhed i filen = ${danish(unit)} mm).`);

  const marker = comments.map((c) => c.match(/^KERFBOUND(?: h=([\d.]+))?/)).find(Boolean);
  const flipAt = marker ? Number(marker[1] ?? 0) : ctx.bedHeight;
  const root: Mat = [unit, 0, 0, -unit, 0, flipAt];

  const shapes: CadShape[] = [];
  const budget = new Budget();
  const skipped: Record<string, number> = {};
  const skip = (name: string) => (skipped[name] = (skipped[name] ?? 0) + 1);
  let hidden = 0;
  let visited = 0;

  const emit = (s: CadShape | null, groupId: string | undefined) => {
    if (!s) return;
    budget.add(s.kind === 'path' ? s.points.length : 1);
    shapes.push(groupId ? { ...s, groupId } : s);
  };

  const run = (e: Entity, m: Mat, parentLayer: string | null, parentColor: Rgb | null, depth: number, groupId?: string) => {
    if (++visited > 200000) throw new ImportError('DXF-filen er for stor (for mange elementer i blokke). Forenkl tegningen.');
    if (num(e, 67) === 1) return;
    let layerName = value(e, 8) ?? '0';
    if (layerName === '0' && parentLayer !== null) layerName = parentLayer;
    const layer = layers.get(layerName);
    if (layer?.off || num(e, 60) === 1) {
      hidden++;
      return;
    }
    const aci = num(e, 62, 256);
    const tc = value(e, 420) !== undefined ? num(e, 420) : null;
    let color: Rgb | null = null;
    if (tc !== null) color = [(tc >> 16) & 255, (tc >> 8) & 255, tc & 255];
    else if (aci === 0) color = parentColor;
    else if (aci > 0 && aci < 256) color = aciColor(aci);
    color ??= layer?.rgb ?? (layer && !(layer.aci === 7 && layerName === '0') ? aciColor(layer.aci) : null);
    const layerId = layerFromName(layerName, ctx.layers) ?? (color ? layerForColor(color, ctx.layers) : ctx.activeLayerId);
    const name = `${layerName === '0' ? 'DXF' : layerName} ${shapes.length + 1}`;
    // Buer, cirkler og 2D-polylinjer med nedadvendt normal er spejlet i x.
    const ocs = num(e, 230, 1) < 0 ? mul(m, scale(-1, 1)) : m;

    switch (e.type) {
      case 'LINE': {
        const a = apply(m, num(e, 10), num(e, 20)), b = apply(m, num(e, 11), num(e, 21));
        if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-4) emit({ id: uid(), name, kind: 'line', layerId, rotation: 0, x1: a.x, y1: a.y, x2: b.x, y2: b.y }, groupId);
        return;
      }
      case 'CIRCLE':
        if (num(e, 40) > 0) emit(ellipseShape(ocs, num(e, 10), num(e, 20), num(e, 40), num(e, 40), layerId, name), groupId);
        return;
      case 'ARC': {
        const r = num(e, 40);
        if (!(r > 0)) return;
        const a0 = (num(e, 50) * Math.PI) / 180;
        let sweep = (num(e, 51) * Math.PI) / 180 - a0;
        while (sweep <= 1e-9) sweep += 2 * Math.PI;
        const cx = num(e, 10), cy = num(e, 20);
        const pts = [apply(ocs, cx + Math.cos(a0) * r, cy + Math.sin(a0) * r)];
        arcPoints(ocs, cx, cy, r, r, 0, a0, sweep, pts);
        emit(pathShape(pts, false, layerId, name), groupId);
        return;
      }
      case 'ELLIPSE': {
        const ax = num(e, 11), ay = num(e, 21), ratio = num(e, 40, 1);
        const side = num(e, 230, 1) < 0 ? -1 : 1;
        const unitCircle = mul(m, [ax, ay, -ay * ratio * side, ax * ratio * side, num(e, 10), num(e, 20)]);
        const start = num(e, 41, 0);
        let sweep = num(e, 42, 2 * Math.PI) - start;
        while (sweep <= 1e-9) sweep += 2 * Math.PI;
        if (Math.abs(sweep - 2 * Math.PI) < 1e-4) {
          emit(ellipseShape(unitCircle, 0, 0, 1, 1, layerId, name), groupId);
        } else {
          const pts = [apply(unitCircle, Math.cos(start), Math.sin(start))];
          arcPoints(unitCircle, 0, 0, 1, 1, 0, start, sweep, pts);
          emit(pathShape(pts, false, layerId, name), groupId);
        }
        return;
      }
      case 'LWPOLYLINE': case 'POLYLINE': {
        const flags = num(e, 70);
        if (flags & (16 | 64)) {
          skip('3D-net');
          return;
        }
        const v: { x: number; y: number; b: number }[] = [];
        if (e.type === 'LWPOLYLINE') {
          for (const [code, raw] of e.codes) {
            if (code === 10) v.push({ x: parseFloat(raw) || 0, y: 0, b: 0 });
            else if (code === 20 && v.length) v[v.length - 1].y = parseFloat(raw) || 0;
            else if (code === 42 && v.length) v[v.length - 1].b = parseFloat(raw) || 0;
          }
        } else {
          // Flag 16 er splinens styrepunkter; kurven selv er de øvrige punkter.
          for (const r of e.vertices) if (!(num(r, 70) & 16)) v.push({ x: num(r, 10), y: num(r, 20), b: num(r, 42) });
        }
        if (v.length < 2) return;
        const plane = e.type === 'POLYLINE' && flags & 8 ? m : ocs;
        const closed = (flags & 1) === 1;
        const pts = [apply(plane, v[0].x, v[0].y)];
        for (let i = 0; i < v.length - (closed ? 0 : 1); i++) bulgePoints(plane, v[i], v[(i + 1) % v.length], v[i].b, pts);
        emit(pathShape(pts, closed, layerId, name), groupId);
        return;
      }
      case 'SPLINE':
        emit(pathShape(splinePoints(m, e), (num(e, 70) & 1) === 1, layerId, name), groupId);
        return;
      case 'INSERT': {
        const b = blocks.get(value(e, 2) ?? '');
        if (!b || depth >= 16) {
          skip('manglende blok');
          return;
        }
        const cols = Math.max(1, num(e, 70, 1)), rows = Math.max(1, num(e, 71, 1));
        if (cols * rows > 10000) throw new ImportError('DXF-filen har et blokgitter med over 10.000 kopier.');
        const group = groupId ?? (b.items.length * cols * rows > 1 ? uid() : undefined);
        const base = mul(ocs, mul(translate(num(e, 10), num(e, 20)), rotate(num(e, 50))));
        for (let col = 0; col < cols; col++) {
          for (let row = 0; row < rows; row++) {
            const at = mul(base, mul(translate(col * num(e, 44), row * num(e, 45)), mul(scale(num(e, 41, 1), num(e, 42, 1)), translate(-b.x, -b.y))));
            for (const item of b.items) run(item, at, layerName, color, depth + 1, group);
          }
        }
        return;
      }
      default:
        skip(SKIP_NAMES[e.type] ?? e.type.toLowerCase());
    }
  };

  for (const e of entities) run(e, root, null, null, 0);

  const parts = Object.entries(skipped).map(([name, n]) => `${n} × ${name}`);
  if (parts.length) messages.push(`Sprunget over, fordi det ikke kan skæres: ${parts.join(', ')}.${skipped.tekst ? ' Konvertér tekst til kurver i tegneprogrammet.' : ''}`);
  if (hidden) messages.push(`${plural(hidden, 'element', 'elementer')} på slukkede lag er sprunget over.`);
  if (!complete) messages.push('Filen slutter uventet og er måske afbrudt. Kontrollér, at alt er kommet med.');
  return { shapes, messages, position: marker ? 'exact' : 'bed' };
}
