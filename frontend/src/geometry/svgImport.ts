import type { CadShape, Point } from '../types';
import { parseXml, XmlError, type XmlNode } from '../xmlLite';
import {
  apply, arcPoints, base64Decode, Budget, ellipseShape, flattenCubic, IDENTITY, ImportError, imageInfo, imageShape,
  layerForColor, Mat, mul, ParseCtx, ParsedFile, parseColor, pathShape, plural, rectShape, rotate, scale, translate,
} from '../importGeom';
import { uid } from './shapes';

// --- Længder og transformationer ---
const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, q: 0.25, m: 1000 };

function splitLength(value: string | undefined): { n: number; unit: string } | null {
  const m = value?.trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*([a-z%]*)$/i);
  return m ? { n: parseFloat(m[1]), unit: m[2].toLowerCase() } : null;
}

function parseTransform(value: string | undefined): Mat {
  let m = IDENTITY;
  for (const t of (value ?? '').matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const a = (t[2].match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number);
    let n = IDENTITY;
    if (t[1] === 'matrix' && a.length === 6) n = a as unknown as Mat;
    else if (t[1] === 'translate') n = translate(a[0] ?? 0, a[1] ?? 0);
    else if (t[1] === 'scale') n = scale(a[0] ?? 1, a[1] ?? a[0] ?? 1);
    else if (t[1] === 'rotate') n = mul(translate(a[1] ?? 0, a[2] ?? 0), mul(rotate(a[0] ?? 0), translate(-(a[1] ?? 0), -(a[2] ?? 0))));
    else if (t[1] === 'skewX') n = [1, 0, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 1, 0, 0];
    else if (t[1] === 'skewY') n = [1, Math.tan(((a[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
    m = mul(m, n);
  }
  return m;
}

function viewBoxOf(node: XmlNode): number[] | null {
  const v = node.attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
  return v && v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0 ? v : null;
}

/** Afbildning af viewBox ind i en flade på w x h efter preserveAspectRatio. */
function fitViewBox(vb: number[], w: number, h: number, par: string | undefined): Mat {
  let sx = w / vb[2], sy = h / vb[3];
  const [align, mode] = (par ?? 'xMidYMid meet').trim().replace(/^defer\s+/, '').split(/\s+/);
  let tx = 0, ty = 0;
  if (align !== 'none') {
    sx = sy = mode === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
    const part = (key: string) => (key === 'Min' ? 0 : key === 'Max' ? 1 : 0.5);
    tx = (w - vb[2] * sx) * part(align.slice(1, 4));
    ty = (h - vb[3] * sy) * part(align.slice(5, 8));
  }
  return [sx, 0, 0, sy, tx - vb[0] * sx, ty - vb[1] * sy];
}

// --- Stil ---
type Props = Record<string, string>;
interface Rule { tag: string; id: string; classes: string[]; weight: number; props: Props }

function declarations(text: string): Props {
  const out: Props = {};
  for (const part of text.split(';')) {
    const at = part.indexOf(':');
    if (at > 0) out[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).replace(/!important/i, '').trim();
  }
  return out;
}

function parseCss(css: string): Rule[] {
  const rules: Rule[] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const props = declarations(m[2]);
    for (const selector of m[1].split(',')) {
      const last = selector.trim().split(/[\s>+~]+/).pop() ?? '';
      const s = last.match(/^([\w-]+|\*)?((?:[.#][\w-]+)*)$/);
      if (!s || !last) continue;
      const tag = s[1] && s[1] !== '*' ? s[1] : '';
      const id = s[2].match(/#([\w-]+)/)?.[1] ?? '';
      const classes = [...s[2].matchAll(/\.([\w-]+)/g)].map((c) => c[1]);
      rules.push({ tag, id, classes, weight: (id ? 100 : 0) + classes.length * 10 + (tag ? 1 : 0), props });
    }
  }
  return rules.sort((a, b) => a.weight - b.weight);
}

const STYLE_KEYS = ['display', 'visibility', 'opacity', 'fill', 'stroke', 'fill-opacity', 'stroke-opacity', 'color', 'clip-path'];
const INHERITED = ['visibility', 'fill', 'stroke', 'fill-opacity', 'stroke-opacity', 'color'];

function styleOf(node: XmlNode, tag: string, parent: Props, rules: Rule[]): Props {
  const own: Props = {};
  for (const key of STYLE_KEYS) if (node.attrs[key] !== undefined) own[key] = node.attrs[key].trim();
  const classes = (node.attrs.class ?? '').split(/\s+/);
  for (const r of rules) {
    if ((r.tag && r.tag !== tag) || (r.id && r.id !== node.attrs.id) || !r.classes.every((c) => classes.includes(c))) continue;
    Object.assign(own, r.props);
  }
  if (node.attrs.style) Object.assign(own, declarations(node.attrs.style));
  for (const key of INHERITED) if ((own[key] === undefined || own[key] === 'inherit') && parent[key] !== undefined) own[key] = parent[key];
  return own;
}

// --- Stier ---
interface SubPath { points: Point[]; closed: boolean }

/** Læser alle stikommandoer og deler kurverne op i mm efter transformationen m. */
function flattenPathData(d: string, m: Mat): SubPath[] {
  const result: SubPath[] = [];
  let at = 0;
  const skip = () => {
    while (at < d.length && /[\s,]/.test(d[at])) at++;
  };
  const numberRe = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
  const num = (): number => {
    skip();
    numberRe.lastIndex = at;
    const r = numberRe.exec(d);
    if (!r) throw new RangeError('slut');
    at = numberRe.lastIndex;
    return parseFloat(r[0]);
  };
  const flag = (): number => {
    skip();
    if (d[at] !== '0' && d[at] !== '1') throw new RangeError('slut');
    return Number(d[at++]);
  };

  let cmd = '';
  let x = 0, y = 0, startX = 0, startY = 0;
  let c2: Point | null = null; // sidste 2. kontrolpunkt fra C/S
  let q1: Point | null = null; // sidste kontrolpunkt fra Q/T
  let cur: Point[] = [];
  const end = (closed: boolean) => {
    if (cur.length >= 2) result.push({ points: cur, closed });
    cur = [];
  };
  const begin = () => {
    if (!cur.length) cur.push(apply(m, x, y));
  };
  const cubic = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    begin();
    flattenCubic(cur[cur.length - 1], apply(m, x1, y1), apply(m, x2, y2), apply(m, x3, y3), cur);
    x = x3;
    y = y3;
  };
  const quad = (qx: number, qy: number, x2: number, y2: number) =>
    cubic(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x2 + (2 / 3) * (qx - x2), y2 + (2 / 3) * (qy - y2), x2, y2);

  try {
    for (;;) {
      skip();
      if (at >= d.length) break;
      if (/[a-zA-Z]/.test(d[at])) cmd = d[at++];
      else if (!cmd || cmd === 'z' || cmd === 'Z') break;
      const rel = cmd === cmd.toLowerCase();
      const ox = rel ? x : 0, oy = rel ? y : 0;
      let nextC2: Point | null = null;
      let nextQ: Point | null = null;
      switch (cmd.toUpperCase()) {
        case 'M': {
          const nx = ox + num(), ny = oy + num();
          end(false);
          x = startX = nx;
          y = startY = ny;
          cur = [apply(m, x, y)];
          cmd = rel ? 'l' : 'L';
          break;
        }
        case 'L': case 'H': case 'V': {
          const up = cmd.toUpperCase();
          const nx = up === 'V' ? x : ox + num();
          const ny = up === 'H' ? y : oy + num();
          begin();
          x = nx;
          y = ny;
          cur.push(apply(m, x, y));
          break;
        }
        case 'C': {
          const x1 = ox + num(), y1 = oy + num(), x2 = ox + num(), y2 = oy + num(), x3 = ox + num(), y3 = oy + num();
          cubic(x1, y1, x2, y2, x3, y3);
          nextC2 = { x: x2, y: y2 };
          break;
        }
        case 'S': {
          const x2 = ox + num(), y2 = oy + num(), x3 = ox + num(), y3 = oy + num();
          cubic(c2 ? 2 * x - c2.x : x, c2 ? 2 * y - c2.y : y, x2, y2, x3, y3);
          nextC2 = { x: x2, y: y2 };
          break;
        }
        case 'Q': {
          const qx = ox + num(), qy = oy + num(), x2 = ox + num(), y2 = oy + num();
          quad(qx, qy, x2, y2);
          nextQ = { x: qx, y: qy };
          break;
        }
        case 'T': {
          const x2 = ox + num(), y2 = oy + num();
          const qx: number = q1 ? 2 * x - q1.x : x, qy: number = q1 ? 2 * y - q1.y : y;
          quad(qx, qy, x2, y2);
          nextQ = { x: qx, y: qy };
          break;
        }
        case 'A': {
          let rx = Math.abs(num()), ry = Math.abs(num());
          const phi = (num() * Math.PI) / 180;
          const large = flag(), sweepFlag = flag();
          const x2 = ox + num(), y2 = oy + num();
          begin();
          if (rx < 1e-9 || ry < 1e-9 || (x2 === x && y2 === y)) {
            cur.push(apply(m, x2, y2));
          } else {
            const cos = Math.cos(phi), sin = Math.sin(phi);
            const dx = (x - x2) / 2, dy = (y - y2) / 2;
            const px = cos * dx + sin * dy, py = -sin * dx + cos * dy;
            const grow = (px * px) / (rx * rx) + (py * py) / (ry * ry);
            if (grow > 1) {
              rx *= Math.sqrt(grow);
              ry *= Math.sqrt(grow);
            }
            const top = rx * rx * ry * ry - rx * rx * py * py - ry * ry * px * px;
            const k = (large === sweepFlag ? -1 : 1) * Math.sqrt(Math.max(0, top) / (rx * rx * py * py + ry * ry * px * px));
            const cpx = (k * rx * py) / ry, cpy = (-k * ry * px) / rx;
            const cx = cos * cpx - sin * cpy + (x + x2) / 2;
            const cy = sin * cpx + cos * cpy + (y + y2) / 2;
            const a0 = Math.atan2((py - cpy) / ry, (px - cpx) / rx);
            let sweep = Math.atan2((-py - cpy) / ry, (-px - cpx) / rx) - a0;
            if (sweepFlag && sweep < 0) sweep += 2 * Math.PI;
            if (!sweepFlag && sweep > 0) sweep -= 2 * Math.PI;
            arcPoints(m, cx, cy, rx, ry, phi, a0, sweep, cur);
            cur[cur.length - 1] = apply(m, x2, y2);
          }
          x = x2;
          y = y2;
          break;
        }
        case 'Z': {
          end(true);
          x = startX;
          y = startY;
          break;
        }
        default:
          throw new RangeError('ukendt kommando');
      }
      c2 = nextC2;
      q1 = nextQ;
    }
  } catch (err) {
    // SVG-reglen: stien tegnes frem til den første fejl.
    if (!(err instanceof RangeError)) throw err;
  }
  end(false);
  return result;
}

// --- Selve tegningen ---
const SKIPPED = new Set(['defs', 'clippath', 'mask', 'marker', 'pattern', 'metadata', 'title', 'desc', 'style', 'script', 'lineargradient', 'radialgradient', 'filter', 'symbol', 'font', 'color-profile', 'cursor', 'view']);
const NAMES: Record<string, string> = { rect: 'Rektangel', circle: 'Cirkel', ellipse: 'Ellipse', line: 'Linje', polyline: 'Streg', polygon: 'Polygon', path: 'Sti', image: 'Billede' };

interface State { m: Mat; style: Props; viewW: number; viewH: number; layer: number | null; depth: number }

export function parseSvg(source: string, ctx: ParseCtx): ParsedFile {
  let doc: { root: XmlNode; comments: string };
  try {
    doc = parseXml(source);
  } catch (err) {
    if (err instanceof XmlError) throw new ImportError('SVG-filen er afbrudt eller beskadiget. Gem den igen fra tegneprogrammet.');
    throw err;
  }
  const root = doc.root;
  const tagOf = (n: XmlNode) => n.name.replace(/^svg:/, '').toLowerCase();
  if (tagOf(root) !== 'svg') throw new ImportError('Filen er ikke en SVG-tegning.');

  const ids = new Map<string, XmlNode>();
  let css = '';
  const index = (n: XmlNode) => {
    if (n.attrs.id !== undefined && !ids.has(n.attrs.id)) ids.set(n.attrs.id, n);
    if (tagOf(n) === 'style') css += n.text;
    n.children.forEach(index);
  };
  index(root);
  const rules = parseCss(css);

  // Punktstørrelsen uden enhed: Illustrator regner 72 pr. tomme, gamle Inkscape 90, ellers 96.
  const version = parseFloat(root.attrs['inkscape:version'] ?? '');
  const illustrator = /Adobe Illustrator/i.test(doc.comments);
  const dpi = illustrator ? 72 : version < 0.92 ? 90 : 96;
  const px = 25.4 / dpi;
  const toMm = (value: string | undefined): number | null => {
    const l = splitLength(value);
    if (!l || l.n <= 0) return null;
    if (l.unit === '' || l.unit === 'px') return l.n * px;
    return UNIT_MM[l.unit] ? l.n * UNIT_MM[l.unit] : null;
  };
  const vb = viewBoxOf(root);
  let width = toMm(root.attrs.width);
  let height = toMm(root.attrs.height);
  const physical = /(mm|cm|in|pt|pc)\s*$/i.test(root.attrs.width ?? '');
  if (vb) {
    width ??= height ? (height * vb[2]) / vb[3] : vb[2] * px;
    height ??= (width * vb[3]) / vb[2];
  }
  const kerfbound = root.attrs['data-kerfbound'] !== undefined;
  let rootM: Mat = vb ? fitViewBox(vb, width!, height!, root.attrs.preserveAspectRatio) : scale(px);
  // Kerfbounds egen eksport har bordets koordinater i viewBox'en.
  if (kerfbound && vb) rootM = mul(translate(vb[0], vb[1]), rootM);

  const shapes: CadShape[] = [];
  const budget = new Budget();
  const count = { text: 0, hidden: 0, invisible: 0, external: 0, clipped: 0, bothColors: 0 };
  const names: Record<string, number> = {};
  const using = new Set<XmlNode>();
  let visited = 0;

  const paint = (style: Props, key: 'fill' | 'stroke'): string | null | undefined => {
    let v = style[key];
    if (v === 'currentColor') v = style.color;
    if (parseFloat(style[`${key}-opacity`] ?? '1') === 0) return null;
    if (v === undefined) return key === 'fill' ? undefined : null;
    return v === 'none' || v === 'transparent' ? null : v;
  };

  /** Lagene en figur skal ligge på: et for stregen, og et til hvis fyldet har sin egen farve. */
  const layersFor = (st: State): number[] => {
    if (st.layer !== null) return [st.layer];
    const fill = paint(st.style, 'fill');
    const stroke = paint(st.style, 'stroke');
    const layerOf = (v: string | null | undefined) => {
      const rgb = v ? parseColor(v) : null;
      return rgb ? layerForColor(rgb, ctx.layers) : ctx.activeLayerId;
    };
    if (stroke === null) {
      if (fill === null) return [];
      return [layerOf(fill)];
    }
    const out = [layerOf(stroke)];
    const rgb = fill ? parseColor(fill) : null;
    if (rgb && Math.min(...rgb) < 250) {
      const second = layerForColor(rgb, ctx.layers);
      if (second !== out[0]) {
        out.push(second);
        count.bothColors++;
      }
    }
    return out;
  };

  const emit = (node: XmlNode, tag: string, st: State, make: (layerId: number, name: string) => (CadShape | null)[]) => {
    if (st.style.visibility === 'hidden' || st.style.visibility === 'collapse') {
      count.hidden++;
      return;
    }
    const layers = tag === 'image' ? [st.layer ?? ctx.activeLayerId] : layersFor(st);
    if (!layers.length) {
      count.invisible++;
      return;
    }
    const label = node.attrs['data-name'] ?? node.attrs['inkscape:label'];
    const name = label?.trim() || `${NAMES[tag]} ${(names[tag] = (names[tag] ?? 0) + 1)}`;
    for (const layerId of layers) {
      const made = make(layerId, name).filter((s): s is CadShape => s !== null);
      // Delstier i samme figur holdes sammen, så huller følger med figuren.
      const groupId = made.length > 1 ? uid() : undefined;
      for (const s of made) {
        budget.add(s.kind === 'path' ? s.points.length : 1);
        shapes.push(groupId ? { ...s, groupId } : s);
      }
    }
  };

  const walk = (node: XmlNode, parent: State, viaUse = false) => {
    if (++visited > 200000 || parent.depth > 60) throw new ImportError('Filen er for stor eller indlejret for dybt. Forenkl tegningen.');
    const tag = tagOf(node);
    if ((SKIPPED.has(tag) && !(viaUse && tag === 'symbol')) || (tag.includes(':') && !viaUse)) return;
    const style = styleOf(node, tag, parent.style, rules);
    if (style.display === 'none' || parseFloat(style.opacity ?? '1') === 0) {
      count.hidden++;
      return;
    }
    if (style['clip-path'] && style['clip-path'] !== 'none') count.clipped++;
    const data = node.attrs['data-layer'];
    const layer = data !== undefined && ctx.layers[Number(data)] ? Number(data) : parent.layer;
    const st: State = { ...parent, style, layer, depth: parent.depth + 1, m: mul(parent.m, parseTransform(node.attrs.transform)) };
    const len = (key: string, ref: number, def = 0): number => {
      const l = splitLength(node.attrs[key]);
      if (!l) return def;
      if (l.unit === '%') return (l.n / 100) * ref;
      return l.unit === '' || l.unit === 'px' ? l.n : ((UNIT_MM[l.unit] ?? px) * l.n) / px;
    };
    const w = () => len('width', st.viewW);
    const h = () => len('height', st.viewH);

    switch (tag) {
      case 'svg': case 'symbol': {
        const isRoot = node === root;
        let inner = st;
        if (!isRoot) {
          const box = viewBoxOf(node);
          const vw = len('width', st.viewW, st.viewW), vh = len('height', st.viewH, st.viewH);
          let m = mul(st.m, translate(len('x', st.viewW), len('y', st.viewH)));
          if (box) m = mul(m, fitViewBox(box, vw, vh, node.attrs.preserveAspectRatio));
          inner = { ...st, m, viewW: box ? box[2] : vw, viewH: box ? box[3] : vh };
        }
        node.children.forEach((c) => walk(c, inner));
        return;
      }
      case 'g': case 'a':
        node.children.forEach((c) => walk(c, st));
        return;
      case 'switch': {
        const first = node.children.find((c) => tagOf(c) !== 'foreignobject' && !c.name.includes(':'));
        if (first) walk(first, st);
        return;
      }
      case 'use': {
        const target = ids.get((node.attrs.href ?? node.attrs['xlink:href'] ?? '').replace(/^#/, ''));
        if (!target || using.has(target)) return;
        using.add(target);
        const moved: State = { ...st, m: mul(st.m, translate(len('x', st.viewW), len('y', st.viewH))) };
        const sized = tagOf(target) === 'symbol' || tagOf(target) === 'svg';
        const source = sized && (node.attrs.width || node.attrs.height)
          ? { ...target, attrs: { ...target.attrs, ...(node.attrs.width ? { width: node.attrs.width } : {}), ...(node.attrs.height ? { height: node.attrs.height } : {}) } }
          : target;
        walk(source, moved, true);
        using.delete(target);
        return;
      }
      case 'rect': {
        let rx = len('rx', st.viewW, -1), ry = len('ry', st.viewH, -1);
        if (rx < 0) rx = ry;
        if (ry < 0) ry = rx;
        emit(node, tag, st, (id, name) => [rectShape(st.m, len('x', st.viewW), len('y', st.viewH), w(), h(), rx, ry, id, name)]);
        return;
      }
      case 'circle': case 'ellipse': {
        const rx = tag === 'circle' ? len('r', st.viewW) : len('rx', st.viewW, len('ry', st.viewH));
        const ry = tag === 'circle' ? rx : len('ry', st.viewH, rx);
        if (rx > 0 && ry > 0) emit(node, tag, st, (id, name) => [ellipseShape(st.m, len('cx', st.viewW), len('cy', st.viewH), rx, ry, id, name)]);
        return;
      }
      case 'line':
        emit(node, tag, st, (id, name) => {
          const a = apply(st.m, len('x1', st.viewW), len('y1', st.viewH));
          const b = apply(st.m, len('x2', st.viewW), len('y2', st.viewH));
          return Math.hypot(b.x - a.x, b.y - a.y) > 1e-4 && Number.isFinite(a.x + a.y + b.x + b.y)
            ? [{ id: uid(), name, kind: 'line', layerId: id, rotation: 0, x1: a.x, y1: a.y, x2: b.x, y2: b.y }]
            : [];
        });
        return;
      case 'polyline': case 'polygon': {
        const n = (node.attrs.points ?? '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];
        const pts: Point[] = [];
        for (let i = 0; i + 1 < n.length; i += 2) pts.push(apply(st.m, n[i], n[i + 1]));
        emit(node, tag, st, (id, name) => [pathShape(pts, tag === 'polygon', id, name)]);
        return;
      }
      case 'path': {
        const subs = flattenPathData(node.attrs.d ?? '', st.m);
        if (subs.length) emit(node, tag, st, (id, name) => subs.map((s, i) => pathShape(s.points, s.closed, id, subs.length > 1 ? `${name}.${i + 1}` : name)));
        return;
      }
      case 'image': {
        const href = node.attrs.href ?? node.attrs['xlink:href'] ?? '';
        const inline = href.match(/^data:image\/[\w.+-]+;base64,([\s\S]*)$/i);
        let bytes: Uint8Array | null = null;
        try {
          bytes = inline ? base64Decode(inline[1]) : null;
        } catch {
          bytes = null;
        }
        const info = bytes && imageInfo(bytes);
        if (!info) {
          count.external++;
          return;
        }
        let bw = w() || info.width, bh = h() || info.height;
        let x = len('x', st.viewW), y = len('y', st.viewH);
        const fit = fitViewBox([0, 0, info.width, info.height], bw, bh, node.attrs.preserveAspectRatio);
        x += fit[4];
        y += fit[5];
        bw = info.width * fit[0];
        bh = info.height * fit[3];
        const url = `data:${info.mime};base64,${inline![1].replace(/\s+/g, '')}`;
        emit(node, tag, st, (id, name) => [imageShape(url, info, st.m, x, y, bw, bh, id, name)]);
        return;
      }
      case 'text': case 'flowroot': case 'textpath': case 'foreignobject':
        count.text++;
        return;
    }
  };

  walk(root, { m: rootM, style: {}, viewW: vb ? vb[2] : (width ?? 0) / px, viewH: vb ? vb[3] : (height ?? 0) / px, layer: null, depth: 0 });

  const messages: string[] = [];
  if (count.text) {
    messages.push(`${plural(count.text, 'tekstfelt', 'tekstfelter')} er ikke importeret. Konvertér teksten til kurver i tegneprogrammet (Inkscape: Sti > Objekt til sti, Illustrator: Skrift > Opret konturer), og importér igen.`);
  }
  if (count.hidden) messages.push(`${plural(count.hidden, 'skjult element', 'skjulte elementer')} er sprunget over.`);
  if (count.invisible) messages.push(`${plural(count.invisible, 'figur', 'figurer')} uden streg og fyld er sprunget over.`);
  if (count.external) messages.push(`${plural(count.external, 'billede', 'billeder')} ligger uden for filen og er ikke med. Indlejr billederne, og gem igen.`);
  if (count.clipped) messages.push('Beskæring (klippesti) bruges ikke, så de beskårne figurer er med i hel størrelse. Kontrollér tegningen.');
  if (count.bothColors) messages.push('Figurer med streg og fyld i hver sin farve ligger på begge farvers lag.');
  if (!physical && !kerfbound && shapes.length) {
    messages.push(`Filen har ingen mål i mm, så den er læst med ${dpi} punkter pr. tomme. Kontrollér størrelsen.`);
  }
  return { shapes, messages, position: kerfbound ? 'exact' : 'free' };
}

// Scanline Fill generator for closed polygons
export function generateScanlineFill(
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
