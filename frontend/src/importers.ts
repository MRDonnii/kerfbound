// LightBurn (.lbrn2/.lbrn/.clb), HPGL/PLT og G-code. Alle tre måler y opad på bordet.
import type { CadShape, LayerConfig, LayerMode, MaterialPreset, Point, SubLayerOp } from './types';
import { uid } from './geometry/shapes';
import { child, parseXml, XmlError, type XmlNode } from './xmlLite';
import {
  apply, arcPoints, base64Decode, Budget, danish, ellipseShape, flattenCubic, IDENTITY, ImportError, imageInfo,
  imageShape, Mat, mul, ParseCtx, ParsedFile, pathShape, plural, rectShape, scale,
} from './importGeom';

// --- LightBurn ---
function xmlRoot(text: string, expected: string, what: string): XmlNode {
  let root: XmlNode;
  try {
    root = parseXml(text).root;
  } catch (err) {
    if (err instanceof XmlError) throw new ImportError(`${what} er afbrudt eller beskadiget. Gem den igen fra LightBurn.`);
    throw err;
  }
  if (root.name !== expected) throw new ImportError(`Filen er ikke ${what === 'Biblioteket' ? 'et LightBurn-materialebibliotek' : 'et LightBurn-projekt'}.`);
  return root;
}

/** Et tal fra <navn Value="…"/>; 0 er en rigtig værdi. */
function setting(node: XmlNode, name: string): number | undefined {
  const n = parseFloat(child(node, name)?.attrs.Value ?? '');
  return Number.isFinite(n) ? n : undefined;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function lightBurnMode(node: XmlNode): { mode: LayerMode; alsoLine: boolean } {
  const type = (node.attrs.type ?? 'Cut').toLowerCase().replace(/[^a-z+]/g, '');
  if (type === 'scan') return { mode: 'fill', alsoLine: false };
  if (type.includes('scan+') || type === 'scancut') return { mode: 'fill', alsoLine: true };
  if (type === 'image') return { mode: 'image', alsoLine: false };
  if (type.startsWith('offset')) return { mode: 'offset-fill', alsoLine: false };
  return { mode: 'line', alsoLine: false };
}

/** Kun de felter, der står i filen. LightBurn gemmer altid hastighed i mm/s. */
function cutValues(cs: XmlNode): Partial<LayerConfig> {
  const out: Partial<LayerConfig> = { mode: lightBurnMode(cs).mode };
  const speed = setting(cs, 'speed');
  if (speed !== undefined && speed > 0) out.speed = Math.max(1, Math.round(speed * 60));
  const power = setting(cs, 'maxPower');
  if (power !== undefined) out.power = clamp(power, 0, 100);
  const minPower = setting(cs, 'minPower');
  if (minPower !== undefined) out.minPower = clamp(minPower, 0, 100);
  const passes = setting(cs, 'numPasses');
  if (passes !== undefined) out.passes = clamp(Math.round(passes), 1, 100);
  const z = setting(cs, 'zPerPass');
  if (z !== undefined) out.zStep = z;
  const interval = setting(cs, 'interval');
  if (interval !== undefined && interval > 0) out.lineInterval = clamp(interval, 0.02, 10);
  const angle = setting(cs, 'angle');
  if (angle !== undefined) out.fillAngle = angle;
  const kerf = setting(cs, 'kerf');
  if (kerf !== undefined) out.kerf = clamp(kerf, -2, 2);
  const air = setting(cs, 'runBlower') ?? setting(cs, 'airAssist');
  if (air !== undefined) out.airAssist = air !== 0;
  return out;
}

function layerPatch(cs: XmlNode, id: number): Partial<LayerConfig> {
  const output = setting(cs, 'doOutput') !== 0;
  const show = setting(cs, 'hide') !== 1;
  if (id >= 30) return { output: false, show };
  const patch: Partial<LayerConfig> = { ...cutValues(cs), output, show };
  const name = child(cs, 'name')?.attrs.Value?.trim();
  if (name && !/^C\d\d$/.test(name)) patch.name = name;
  const extra = cs.children.filter((c) => c.name === 'SubLayer');
  if (lightBurnMode(cs).alsoLine) extra.unshift({ ...cs, attrs: { type: 'Cut' }, children: cs.children });
  patch.subLayers = extra.map((sub): SubLayerOp => {
    const v = { ...patch, ...cutValues(sub) };
    return {
      id: uid(), mode: v.mode!, speed: v.speed ?? 1000, power: v.power ?? 0, passes: v.passes ?? 1,
      lineInterval: v.lineInterval ?? 0.15, fillAngle: v.fillAngle ?? 0, overscan: 0, kerf: v.kerf ?? 0, airAssist: v.airAssist ?? false,
    };
  });
  return patch;
}

interface Vertex { x: number; y: number; c0: Point | null; c1: Point | null }
interface Prim { bezier: boolean; a: number; b: number }

const NUM = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';

function control(x: string | undefined, y: string | undefined): Point | null {
  // "c0x1" uden y-værdi betyder, at punktet intet styrepunkt har.
  return x !== undefined && y !== undefined ? { x: parseFloat(x), y: parseFloat(y) } : null;
}

function parseVertices(list: string): Vertex[] {
  const out: Vertex[] = [];
  const head = new RegExp(`^V\\s*(${NUM})\\s+(${NUM})`);
  const ctrl = new RegExp(`c([01])([xy])\\s*(${NUM})`, 'g');
  for (const part of list.split(/(?=V)/)) {
    const m = part.match(head);
    if (!m) continue;
    const c: Record<string, string> = {};
    for (const k of part.matchAll(ctrl)) c[k[1] + k[2]] = k[3];
    out.push({ x: parseFloat(m[1]), y: parseFloat(m[2]), c0: control(c['0x'], c['0y']), c1: control(c['1x'], c['1y']) });
  }
  return out;
}

function parsePrims(list: string, vertices: Vertex[]): Prim[] {
  const whole = list.trim().match(/^(Line|Bezier)(Closed)?$/i);
  if (whole) {
    const n = vertices.length - (whole[2] ? 0 : 1);
    return Array.from({ length: Math.max(0, n) }, (_, i) => {
      const b = (i + 1) % vertices.length;
      return { bezier: Boolean(vertices[i].c0 || vertices[b].c1), a: i, b };
    });
  }
  return [...list.matchAll(/([LB])\s*(\d+)\s+(\d+)/g)].map((m) => ({ bezier: m[1] === 'B', a: Number(m[2]), b: Number(m[3]) }));
}

function lightBurnPaths(vertices: Vertex[], prims: Prim[], m: Mat): { points: Point[]; closed: boolean }[] {
  const out: { points: Point[]; closed: boolean }[] = [];
  let points: Point[] = [];
  let first = -1, last = -1;
  const flush = () => {
    if (points.length > 1) out.push({ points, closed: first === last });
    points = [];
  };
  for (const prim of prims) {
    const a = vertices[prim.a], b = vertices[prim.b];
    if (!a || !b) continue;
    if (prim.a !== last || !points.length) {
      flush();
      first = prim.a;
      points = [apply(m, a.x, a.y)];
    }
    const end = apply(m, b.x, b.y);
    if (prim.bezier) {
      const c0 = a.c0 ?? a, c1 = b.c1 ?? b;
      flattenCubic(points[points.length - 1], apply(m, c0.x, c0.y), apply(m, c1.x, c1.y), end, points);
    } else points.push(end);
    last = prim.b;
  }
  flush();
  return out;
}

function xform(node: XmlNode): Mat | null {
  const p = child(node, 'XForm')?.text.trim().split(/\s+/).map(Number);
  return p && p.length >= 6 && p.every(Number.isFinite) ? (p.slice(0, 6) as Mat) : null;
}

/** Konkave hjørner (negativ radius i LightBurn). */
function inwardRect(m: Mat, w: number, h: number, r: number): Point[] {
  const x = w / 2, y = h / 2;
  const pts: Point[] = [apply(m, -x + r, -y)];
  const corner = (cx: number, cy: number, start: number) => {
    pts.push(apply(m, cx + Math.cos(start) * r, cy + Math.sin(start) * r));
    arcPoints(m, cx, cy, r, r, 0, start, -Math.PI / 2, pts);
  };
  corner(x, -y, Math.PI);
  corner(x, y, -Math.PI / 2);
  corner(-x, y, 0);
  corner(-x, -y, Math.PI / 2);
  return pts;
}

export function parseLightBurn(text: string, ctx: ParseCtx): ParsedFile {
  const root = xmlRoot(text, 'LightBurnProject', 'LightBurn-filen');
  const mirrorX = /^true$/i.test(root.attrs.MirrorX ?? '');
  const mirrorY = /^true$/i.test(root.attrs.MirrorY ?? '');
  // LightBurns koordinater går ud fra maskinens nulpunkt; MirrorX/Y siger, i hvilken side og ende det ligger.
  const view: Mat = [mirrorX ? -1 : 1, 0, 0, mirrorY ? 1 : -1, mirrorX ? ctx.bedWidth : 0, mirrorY ? 0 : ctx.bedHeight];

  const layerPatches: Record<number, Partial<LayerConfig>> = {};
  for (const cs of root.children) {
    if (cs.name !== 'CutSetting' && cs.name !== 'CutSetting_Img') continue;
    const id = setting(cs, 'index') ?? 0;
    if (id >= 0 && id <= 31) layerPatches[id] = layerPatch(cs, id);
  }

  // lbrn2 deler ens punktlister mellem figurer med VertID/PrimID.
  const verts = new Map<string, Vertex[]>();
  const primTexts = new Map<string, string>();
  const collect = (n: XmlNode) => {
    const v = child(n, 'VertList');
    if (v && n.attrs.VertID !== undefined) verts.set(n.attrs.VertID, parseVertices(v.text));
    const p = child(n, 'PrimList');
    if (p && n.attrs.PrimID !== undefined) primTexts.set(n.attrs.PrimID, p.text);
    n.children.forEach(collect);
  };
  collect(root);

  const shapes: CadShape[] = [];
  const budget = new Budget();
  let plainText = 0, unknown = 0, missingImage = 0, outOfRange = false;
  const counts: Record<string, number> = {};
  const label = (kind: string) => `${kind} ${(counts[kind] = (counts[kind] ?? 0) + 1)}`;
  const emit = (s: CadShape | null, groupId: string | undefined) => {
    if (!s) return;
    budget.add(s.kind === 'path' ? s.points.length : 1);
    shapes.push(groupId ? { ...s, groupId } : s);
  };

  const path = (node: XmlNode, m: Mat): { points: Point[]; closed: boolean }[] => {
    const list = child(node, 'VertList');
    let vertices = list ? parseVertices(list.text) : verts.get(node.attrs.VertID ?? '') ?? [];
    let prims: Prim[];
    if (vertices.length) {
      prims = parsePrims(child(node, 'PrimList')?.text ?? primTexts.get(node.attrs.PrimID ?? '') ?? '', vertices);
    } else {
      // Den gamle .lbrn: <V vx vy …/> og <P T p0 p1/>.
      vertices = node.children.filter((c) => c.name === 'V').map((v) => ({
        x: parseFloat(v.attrs.vx) || 0, y: parseFloat(v.attrs.vy) || 0,
        c0: control(v.attrs.c0x, v.attrs.c0y), c1: control(v.attrs.c1x, v.attrs.c1y),
      }));
      prims = node.children.filter((c) => c.name === 'P').map((p) => ({ bezier: p.attrs.T === 'B', a: Number(p.attrs.p0), b: Number(p.attrs.p1) }));
    }
    return lightBurnPaths(vertices, prims, m);
  };

  const walk = (node: XmlNode, parent: Mat, groupId?: string, inherited?: number) => {
    const local = xform(node) ?? IDENTITY;
    const x = mul(parent, local);
    const m = mul(view, x);
    const cut = node.attrs.CutIndex !== undefined ? Number(node.attrs.CutIndex) : inherited ?? 0;
    const layerId = Number.isInteger(cut) && cut >= 0 && cut <= 31 ? cut : ctx.activeLayerId;
    if (layerId !== cut) outOfRange = true;
    const attr = (name: string) => parseFloat(node.attrs[name] ?? '') || 0;

    switch (node.attrs.Type) {
      case 'Group': {
        const group = groupId ?? uid();
        for (const c of child(node, 'Children')?.children ?? []) if (c.name === 'Shape') walk(c, x, group);
        return;
      }
      case 'Rect': {
        const w = attr('W'), h = attr('H'), r = attr('Cr');
        const name = label('Rektangel');
        if (r < 0 && w > 0 && h > 0) emit(pathShape(inwardRect(m, w, h, Math.min(-r, w / 2, h / 2)), true, layerId, name), groupId);
        else emit(rectShape(m, -w / 2, -h / 2, w, h, r, r, layerId, name), groupId);
        return;
      }
      case 'Ellipse':
        if (attr('Rx') > 0 && attr('Ry') > 0) emit(ellipseShape(m, 0, 0, attr('Rx'), attr('Ry'), layerId, label('Ellipse')), groupId);
        return;
      case 'Polygon': {
        const sides = Math.max(3, Math.round(attr('N')) || 6), rx = attr('Rx'), ry = attr('Ry');
        if (!(rx > 0 && ry > 0)) return;
        const su = Math.hypot(m[0], m[1]), sv = Math.hypot(m[2], m[3]);
        const name = label('Polygon');
        if (Math.abs(rx * su - ry * sv) < 1e-4 && Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-6 * su * sv) {
          const c = apply(m, 0, 0);
          const rotation = (Math.atan2(m[1], m[0]) * 180) / Math.PI + 90;
          emit({ id: uid(), name, kind: 'polygon', layerId, rotation: ((rotation % (360 / sides)) + 360 / sides) % (360 / sides), cx: c.x, cy: c.y, radius: rx * su, sides }, groupId);
        } else {
          const pts = Array.from({ length: sides }, (_, i) => apply(m, rx * Math.cos((2 * Math.PI * i) / sides), ry * Math.sin((2 * Math.PI * i) / sides)));
          emit(pathShape(pts, true, layerId, name), groupId);
        }
        return;
      }
      case 'Path': {
        const subs = path(node, m);
        const name = label('Sti');
        const group = groupId ?? (subs.length > 1 ? uid() : undefined);
        subs.forEach((s, i) => emit(pathShape(s.points, s.closed, layerId, subs.length > 1 ? `${name}.${i + 1}` : name), group));
        return;
      }
      case 'Text': {
        const backup = child(node, 'BackupPath');
        if (backup) {
          // Kurverne, LightBurn selv har dannet af teksten; de har deres egen XForm.
          const bx = xform(backup);
          const subs = path(backup, bx ? mul(view, mul(parent, bx)) : m);
          if (subs.length) {
            const name = `Tekst ${(node.attrs.Str ?? '').trim()}`.trim();
            const group = groupId ?? (subs.length > 1 ? uid() : undefined);
            subs.forEach((s) => emit(pathShape(s.points, s.closed, layerId, name), group));
            return;
          }
        }
        const str = (node.attrs.Str ?? '').replace(/\r/g, '').trim();
        const size = attr('H');
        if (!str || !(size > 0)) return;
        // n er teksten set i sine egne akser med y nedad.
        const n = mul(m, scale(1, -1));
        const mirrored = n[0] * n[3] - n[1] * n[2] < 0;
        const rotation = (Math.atan2(mirrored ? -n[1] : n[1], mirrored ? -n[0] : n[0]) * 180) / Math.PI;
        const fontSize = size * Math.hypot(m[2], m[3]);
        const lines = str.split('\n');
        const width = Math.max(size * 0.6, Math.max(...lines.map((l) => l.length)) * size * 0.62);
        const ah = Number(node.attrs.Ah ?? 0), av = Number(node.attrs.Av ?? 0);
        const c = apply(m, ah === 1 ? 0 : ah === 2 ? -width / 2 : width / 2, av === 1 ? 0 : av === 2 ? size / 2 : -size / 2);
        const w = width * Math.hypot(m[0], m[1]);
        const font = (node.attrs.Font ?? '').split(',');
        plainText++;
        emit({
          id: uid(), name: `Tekst ${str}`, kind: 'text', layerId, rotation: Math.abs(rotation) < 1e-7 ? 0 : rotation,
          x: c.x - w / 2, y: c.y - fontSize / 2, text: str, fontSize, fontFamily: font[0] || 'sans-serif', letterSpacing: 0,
          ...(Number(font[4]) >= 70 ? { bold: true } : {}), ...(font[5] === '1' ? { italic: true } : {}),
          ...(ah === 1 ? { align: 'center' as const } : ah === 2 ? { align: 'right' as const } : {}),
          ...(mirrored ? { mirrored: true } : {}),
        }, groupId);
        return;
      }
      case 'Bitmap': {
        let info = null;
        const data = (node.attrs.Data ?? '').replace(/\s+/g, '');
        try {
          info = data ? imageInfo(base64Decode(data)) : null;
        } catch {
          info = null;
        }
        const w = attr('W'), h = attr('H');
        if (!info || !(w > 0 && h > 0)) {
          missingImage++;
          return;
        }
        const shape = imageShape(`data:${info.mime};base64,${data}`, info, mul(m, scale(1, -1)), -w / 2, -h / 2, w, h, layerId, label('Billede'));
        if (shape) {
          const gamma = attr('Gamma');
          if (gamma > 0) shape.gamma = clamp(gamma, 0.2, 3);
          shape.contrast = clamp(attr('Contrast'), -100, 100);
          shape.brightness = clamp(attr('Brightness'), -100, 100);
        }
        emit(shape, groupId);
        return;
      }
      default:
        unknown++;
    }
  };
  for (const c of root.children) if (c.name === 'Shape') walk(c, IDENTITY);

  const messages: string[] = [];
  if (plainText) messages.push(`${plural(plainText, 'tekst', 'tekster')} er sat med Kerfbounds skrift. Kontrollér udseende og størrelse.`);
  if (missingImage) messages.push(`${plural(missingImage, 'billede', 'billeder')} ligger ikke i filen og er ikke med.`);
  if (unknown) messages.push(`${plural(unknown, 'figur', 'figurer')} af en ukendt type er sprunget over.`);
  if (outOfRange) messages.push('Nogle figurer havde et ukendt lagnummer og ligger på det valgte lag.');
  const off = Object.entries(layerPatches).filter(([id, p]) => p.output === false && Number(id) < 30).map(([id]) => `C${id.padStart(2, '0')}`);
  if (off.length) messages.push(`Output er slået fra på ${off.join(', ')}, som i LightBurn.`);
  return { shapes, layerPatches, messages, position: 'bed' };
}

/** LightBurns materialebibliotek. */
export function parseClb(text: string): MaterialPreset[] {
  const root = xmlRoot(text, 'LightBurnLibrary', 'Biblioteket');
  const out: MaterialPreset[] = [];
  for (const material of root.children.filter((c) => c.name === 'Material')) {
    for (const entry of material.children.filter((c) => c.name === 'Entry')) {
      const cs = child(entry, 'CutSetting') ?? child(entry, 'CutSetting_Img');
      if (!cs) continue;
      const v = cutValues(cs);
      const thickness = parseFloat((entry.attrs.Thickness ?? '').replace(',', '.'));
      out.push({
        id: uid(),
        material: material.attrs.name || 'Materiale',
        thickness: thickness > 0 ? `${danish(thickness)} mm` : 'Standard',
        operation: entry.attrs.Desc || entry.attrs.NoThickTitle || 'Standard',
        mode: v.mode!,
        // Udeladte felter har LightBurns standardværdier: 100 mm/s og 20 %.
        speed: v.speed ?? 6000,
        power: v.power ?? 20,
        passes: v.passes ?? 1,
        lineInterval: v.lineInterval ?? 0.1,
        airAssist: v.airAssist ?? false,
      });
    }
  }
  if (!out.length) throw new ImportError('Biblioteket indeholder ingen materialer.');
  return out;
}

// --- HPGL / PLT: 40 enheder pr. mm ---
const UNDRAWN: Record<string, string> = { AT: 'bue gennem tre punkter', RT: 'bue gennem tre punkter', BZ: 'Bezier-kurve', BR: 'Bezier-kurve', EW: 'lagkageudsnit', WG: 'lagkageudsnit', RA: 'udfyldt rektangel', RR: 'udfyldt rektangel' };
const PEN_LAYERS: Record<number, number> = { 1: 0, 2: 2, 3: 3, 4: 4, 5: 1, 6: 7, 7: 6, 8: 5 };

export function parseHpgl(text: string, ctx: ParseCtx): ParsedFile {
  const view: Mat = [1 / 40, 0, 0, -1 / 40, 0, ctx.bedHeight];
  const paths: { pen: number; shape: CadShape }[] = [];
  const budget = new Budget();
  const skipped: Record<string, number> = {};
  let labels = 0;
  let missingIp = false;
  let x = 0, y = 0; // plotterenheder
  let pen = 1, down = false, rel = false, known = 0;
  let ip: number[] | null = null;
  let kx = 1, ky = 1, ox = 0, oy = 0; // bruger -> plotterenheder
  let line: Point[] = [];
  let terminator = '\x03';

  const push = (shape: CadShape | null) => {
    if (!shape || pen === 0) return;
    budget.add(shape.kind === 'path' ? shape.points.length : 1);
    paths.push({ pen, shape });
  };
  const flush = () => {
    push(pathShape(line, false, ctx.activeLayerId, 'Streg'));
    line = [];
  };
  const lineTo = (nx: number, ny: number) => {
    if (down) {
      if (!line.length) line.push(apply(view, x, y));
      line.push(apply(view, nx, ny));
    }
    x = nx;
    y = ny;
  };
  const setDown = (d: boolean) => {
    if (!d) flush();
    down = d;
  };
  const move = (nums: number[]) => {
    for (let i = 0; i + 1 < nums.length; i += 2) {
      if (rel) lineTo(x + nums[i] * kx, y + nums[i + 1] * ky);
      else lineTo(ox + nums[i] * kx, oy + nums[i + 1] * ky);
    }
  };
  const arc = (cx: number, cy: number, degrees: number) => {
    const du = (x - cx) / kx, dv = (y - cy) / ky;
    const r = Math.hypot(du, dv);
    if (!(r > 0) || !degrees) return;
    const start = Math.atan2(dv, du), sweep = (degrees * Math.PI) / 180;
    const nx = cx + Math.cos(start + sweep) * r * kx, ny = cy + Math.sin(start + sweep) * r * ky;
    if (down) {
      if (!line.length) line.push(apply(view, x, y));
      arcPoints(mul(view, [kx, 0, 0, ky, cx, cy]), 0, 0, r, r, 0, start, sweep, line);
    }
    x = nx;
    y = ny;
  };
  /** PE: koordinater pakket som tal i grundtal 64 (eller 32 i 7-bit). */
  const encoded = (data: string) => {
    let i = 0, sevenBit = false, fraction = 0, up = false, absolute = false;
    const read = (): number | null => {
      let v = 0, factor = 1;
      while (i < data.length) {
        const c = data.charCodeAt(i++);
        const last = sevenBit ? c >= 95 && c <= 126 : c >= 191 && c <= 254;
        const more = sevenBit ? c >= 63 && c <= 94 : c >= 63 && c <= 126;
        if (!last && !more) continue;
        v += (c - (last ? (sevenBit ? 95 : 191) : 63)) * factor;
        factor *= sevenBit ? 32 : 64;
        if (last) return (v % 2 ? -(v - 1) / 2 : v / 2);
      }
      return null;
    };
    while (i < data.length) {
      const c = data[i];
      if (c === '7') { sevenBit = true; i++; continue; }
      if (c === '<') { up = true; i++; continue; }
      if (c === '=') { absolute = true; i++; continue; }
      if (c === '>') { i++; fraction = read() ?? 0; continue; }
      if (c === ':') {
        i++;
        flush();
        pen = read() ?? pen;
        continue;
      }
      if (data.charCodeAt(i) < 63) { i++; continue; }
      const a = read(), b = read();
      if (a === null || b === null) break;
      const k = 2 ** -fraction;
      setDown(!up);
      if (absolute) lineTo(ox + a * k * kx, oy + b * k * ky);
      else lineTo(x + a * k * kx, y + b * k * ky);
      up = false;
      absolute = false;
    }
  };

  const letters = /[A-Za-z]{2}/g;
  let m: RegExpExecArray | null;
  while ((m = letters.exec(text))) {
    const op = m[0].toUpperCase();
    let at = letters.lastIndex;
    if (op === 'LB') {
      const end = text.indexOf(terminator, at);
      letters.lastIndex = end < 0 ? text.length : end + 1;
      labels++;
      continue;
    }
    if (op === 'DT') {
      terminator = text[at] ?? '\x03';
      letters.lastIndex = at + 1;
      continue;
    }
    if (op === 'PE') {
      const end = text.indexOf(';', at);
      encoded(text.slice(at, end < 0 ? text.length : end));
      letters.lastIndex = end < 0 ? text.length : end + 1;
      known++;
      continue;
    }
    const stop = /[;A-Za-z]/g;
    stop.lastIndex = at;
    at = stop.exec(text)?.index ?? text.length;
    const n = (text.slice(letters.lastIndex, at).match(/[-+]?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    letters.lastIndex = at;
    switch (op) {
      case 'IN': case 'DF':
        flush();
        down = false;
        rel = false;
        kx = ky = 1;
        ox = oy = 0;
        break;
      case 'PU': setDown(false); move(n); known++; break;
      case 'PD': setDown(true); move(n); known++; break;
      case 'PA': rel = false; move(n); known++; break;
      case 'PR': rel = true; move(n); known++; break;
      case 'SP': flush(); pen = n[0] ?? 0; known++; break;
      case 'IP':
        ip = n.length >= 4 ? n.slice(0, 4) : n.length >= 2 ? [n[0], n[1], n[0] + 10000, n[1] + 7200] : null;
        break;
      case 'SC': {
        kx = ky = 1;
        ox = oy = 0;
        if (n.length < 4) break;
        const [a, b, c, d, type] = n;
        const p = ip ?? [0, 0, 0, 0];
        if (type === 2) {
          kx = b;
          ky = d;
          ox = p[0] - a * kx;
          oy = p[1] - c * ky;
        } else if (!ip) {
          missingIp = true;
        } else if (b !== a && d !== c) {
          kx = (p[2] - p[0]) / (b - a);
          ky = (p[3] - p[1]) / (d - c);
          if (type === 1) {
            const k = Math.min(Math.abs(kx), Math.abs(ky));
            kx = Math.sign(kx) * k;
            ky = Math.sign(ky) * k;
          }
          ox = p[0] - a * kx;
          oy = p[1] - c * ky;
        }
        break;
      }
      case 'CI':
        if (n[0] && pen !== 0) {
          flush();
          push(ellipseShape(view, x, y, Math.abs(n[0] * kx), Math.abs(n[0] * ky), ctx.activeLayerId, 'Cirkel'));
          known++;
        }
        break;
      case 'AA': if (n.length >= 3) arc(ox + n[0] * kx, oy + n[1] * ky, n[2]); known++; break;
      case 'AR': if (n.length >= 3) arc(x + n[0] * kx, y + n[1] * ky, n[2]); known++; break;
      case 'EA': case 'ER': {
        if (n.length < 2) break;
        const nx = op === 'EA' ? ox + n[0] * kx : x + n[0] * kx;
        const ny = op === 'EA' ? oy + n[1] * ky : y + n[1] * ky;
        flush();
        push(pathShape([apply(view, x, y), apply(view, nx, y), apply(view, nx, ny), apply(view, x, ny)], true, ctx.activeLayerId, 'Rektangel'));
        known++;
        break;
      }
      default:
        if (UNDRAWN[op]) skipped[UNDRAWN[op]] = (skipped[UNDRAWN[op]] ?? 0) + 1;
    }
  }
  flush();
  if (!known) throw new ImportError('Filen indeholder ingen HPGL-kommandoer, der kan tegnes.');

  // Kun når filen bruger flere penne, giver de hver sin farve.
  const pens = new Set(paths.map((p) => p.pen));
  const counts: Record<string, number> = {};
  const shapes = paths.map(({ pen: p, shape }): CadShape => {
    const kind = shape.name;
    return { ...shape, name: `${kind} ${(counts[kind] = (counts[kind] ?? 0) + 1)}`, layerId: pens.size > 1 ? PEN_LAYERS[p] ?? ctx.activeLayerId : ctx.activeLayerId };
  });
  const messages: string[] = [];
  if (pens.size > 1) messages.push(`Filen bruger ${pens.size} penne, som er lagt på hver sit lag.`);
  if (labels) messages.push(`${plural(labels, 'tekst', 'tekster')} er ikke med. Konvertér teksten til kurver, før filen gemmes.`);
  const parts = Object.entries(skipped).map(([name, n]) => `${n} × ${name}`);
  if (parts.length) messages.push(`Sprunget over: ${parts.join(', ')}.`);
  if (missingIp) messages.push('Filen bruger en skalering, der afhænger af plotteren. Kontrollér målene.');
  return { shapes, messages, position: 'bed' };
}

// --- G-code ---
export function parseGcode(text: string, ctx: ParseCtx): ParsedFile {
  const view: Mat = [1, 0, 0, -1, 0, ctx.bedHeight];
  const shapes: CadShape[] = [];
  const budget = new Budget();
  let x = 0, y = 0, ox = 0, oy = 0, s = 0, unit = 1;
  let motion: number | null = null;
  let abs = true, centerAbs = false, on = false, badArc = 0;
  let line: Point[] = [];
  const flush = () => {
    const shape = pathShape(line, false, ctx.activeLayerId, `Sti ${shapes.length + 1}`);
    line = [];
    if (!shape) return;
    budget.add(shape.points.length);
    shapes.push(shape);
  };
  const wordRe = /([A-Z])([-+]?(?:\d+\.?\d*|\.\d+))/g;

  for (const raw of text.split(/\r\n|\r|\n/)) {
    const clean = raw.replace(/\([^)]*\)/g, '').split(';')[0].replace(/\s+/g, '').toUpperCase();
    if (!clean || clean[0] === '$' || clean[0] === '%') continue;
    const words: Record<string, number> = {};
    const g: number[] = [];
    const ms: number[] = [];
    for (const w of clean.matchAll(wordRe)) {
      if (w[1] === 'G') g.push(Number(w[2]));
      else if (w[1] === 'M') ms.push(Number(w[2]));
      else words[w[1]] = Number(w[2]);
    }
    let special = 0;
    for (const code of g) {
      if (code === 0 || code === 1 || code === 2 || code === 3) motion = code;
      else if (code === 20) unit = 25.4;
      else if (code === 21) unit = 1;
      else if (code === 90) abs = true;
      else if (code === 91) abs = false;
      else if (code === 90.1) centerAbs = true;
      else if (code === 91.1) centerAbs = false;
      else if (code === 4 || code === 10 || code === 28 || code === 30 || code === 92) special = code;
    }
    if (ms.includes(3) || ms.includes(4)) on = true;
    if (ms.includes(5) || ms.includes(2) || ms.includes(30)) {
      on = false;
      flush();
    }
    if (words.S !== undefined && special !== 4) s = words.S;

    const hasXY = words.X !== undefined || words.Y !== undefined;
    if (special === 92) {
      if (words.X !== undefined) ox = x - words.X * unit;
      if (words.Y !== undefined) oy = y - words.Y * unit;
      continue;
    }
    if (special === 28 || special === 30) {
      flush();
      x = y = 0;
      continue;
    }
    const arc = motion === 2 || motion === 3;
    if (special || motion === null || !(hasXY || (arc && (words.I !== undefined || words.J !== undefined)))) continue;
    const nx = words.X === undefined ? x : abs ? words.X * unit + ox : x + words.X * unit;
    const ny = words.Y === undefined ? y : abs ? words.Y * unit + oy : y + words.Y * unit;

    if (!on || s <= 0 || motion === 0) {
      flush();
    } else {
      if (!line.length) line.push(apply(view, x, y));
      if (!arc) line.push(apply(view, nx, ny));
      else {
        const ccw = motion === 3;
        let cx: number | null = null, cy = 0;
        if (words.R !== undefined) {
          const r = words.R * unit;
          const d = Math.hypot(nx - x, ny - y);
          if (d > 1e-9 && Math.abs(r) >= d / 2 - 0.01) {
            const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4)) * (ccw === r > 0 ? 1 : -1);
            cx = (x + nx) / 2 - ((ny - y) / d) * h;
            cy = (y + ny) / 2 + ((nx - x) / d) * h;
          }
        } else if (words.I !== undefined || words.J !== undefined) {
          cx = centerAbs ? (words.I ?? 0) * unit + ox : x + (words.I ?? 0) * unit;
          cy = centerAbs ? (words.J ?? 0) * unit + oy : y + (words.J ?? 0) * unit;
        }
        if (cx === null) {
          badArc++;
          line.push(apply(view, nx, ny));
        } else {
          const r = Math.hypot(x - cx, y - cy);
          const a0 = Math.atan2(y - cy, x - cx);
          let sweep = Math.atan2(ny - cy, nx - cx) - a0;
          if (ccw) while (sweep <= 1e-9) sweep += 2 * Math.PI;
          else while (sweep >= -1e-9) sweep -= 2 * Math.PI;
          arcPoints(view, cx, cy, r, r, 0, a0, sweep, line);
          line[line.length - 1] = apply(view, nx, ny);
        }
      }
    }
    x = nx;
    y = ny;
  }
  flush();
  if (!shapes.length) throw new ImportError('Filen tænder aldrig strålen (M3 eller M4 med S over 0), så der er ingen streger at hente.');
  const messages = badArc ? [`${plural(badArc, 'bue', 'buer')} kunne ikke regnes ud og er blevet til rette streger. Kontrollér tegningen.`] : [];
  return { shapes, messages, position: 'bed' };
}
