// Projektfilen (.kerfbound). Alt kontrolleres ved indlæsning, så en skadet fil aldrig giver en blank skærm.
import type { CadShape, DitherMode, KerfboundProject, LayerConfig, LayerMode, LaserJobOptions, Point, SubLayerOp, VinylConfig } from './types';
import { createDefaultLayers, DEFAULT_LASER_OPTIONS, DEFAULT_VINYL_CONFIG } from './layers';
import { uid } from './geometry/shapes';
import { plural } from './importGeom';

export interface ProjectReadResult {
  project: KerfboundProject;
  /** Hvad der måtte rettes eller udelades. */
  messages: string[];
}

type Obj = Record<string, unknown>;
const MODES: LayerMode[] = ['line', 'fill', 'offset-fill', 'image'];
const DITHERS: DitherMode[] = ['jarvis', 'stucki', 'atkinson', 'floyd', 'halftone', 'threshold', 'grayscale'];
/** Intet bord er i nærheden af 100 m; større tal er skrot. */
const LIMIT = 1e5;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= LIMIT;
const str = (v: unknown, def = '') => (typeof v === 'string' ? v : def);
const pick = <T extends string>(v: unknown, options: T[], def: T): T => (options.includes(v as T) ? (v as T) : def);
const range = (v: unknown, lo: number, hi: number, def: number) => (finite(v) ? Math.max(lo, Math.min(hi, v)) : def);

function point(v: unknown): Point | null {
  return isObj(v) && finite(v.x) && finite(v.y) ? { x: v.x, y: v.y } : null;
}

/** Figuren med kontrollerede felter, eller null hvis den ikke kan reddes. */
function shape(v: unknown, fallbackLayer: number): CadShape | null {
  if (!isObj(v)) return null;
  const nums = (...keys: string[]) => keys.every((k) => finite(v[k]));
  const n = (k: string) => v[k] as number;
  const layer = v.layerId;
  const base = {
    id: str(v.id) || uid(),
    name: str(v.name, 'Figur'),
    layerId: Number.isInteger(layer) && (layer as number) >= 0 && (layer as number) <= 31 ? (layer as number) : fallbackLayer,
    rotation: finite(v.rotation) ? v.rotation : 0,
    ...(typeof v.groupId === 'string' && v.groupId ? { groupId: v.groupId } : {}),
    ...(v.locked === true ? { locked: true } : {}),
    ...(v.hidden === true ? { hidden: true } : {}),
  };
  switch (v.kind) {
    case 'rect':
      if (!nums('x', 'y', 'width', 'height') || n('width') <= 0 || n('height') <= 0) return null;
      return { ...base, kind: 'rect', x: n('x'), y: n('y'), width: n('width'), height: n('height'), cornerRadius: range(v.cornerRadius, 0, LIMIT, 0) };
    case 'ellipse':
      if (!nums('cx', 'cy', 'rx', 'ry') || n('rx') <= 0 || n('ry') <= 0) return null;
      return { ...base, kind: 'ellipse', cx: n('cx'), cy: n('cy'), rx: n('rx'), ry: n('ry') };
    case 'polygon':
      if (!nums('cx', 'cy', 'radius') || n('radius') <= 0) return null;
      return { ...base, kind: 'polygon', cx: n('cx'), cy: n('cy'), radius: n('radius'), sides: Math.round(range(v.sides, 3, 200, 6)) };
    case 'line':
      if (!nums('x1', 'y1', 'x2', 'y2')) return null;
      return { ...base, kind: 'line', x1: n('x1'), y1: n('y1'), x2: n('x2'), y2: n('y2') };
    case 'path': {
      if (!Array.isArray(v.points) || v.points.length < 2) return null;
      const points = v.points.map(point);
      // Et manglende punkt ville ændre formen, så hele stien udelades.
      if (points.some((p) => p === null)) return null;
      return { ...base, kind: 'path', points: points as Point[], closed: v.closed === true };
    }
    case 'text':
      if (!nums('x', 'y', 'fontSize') || n('fontSize') <= 0 || typeof v.text !== 'string') return null;
      return {
        ...base, kind: 'text', x: n('x'), y: n('y'), text: v.text, fontSize: n('fontSize'),
        fontFamily: str(v.fontFamily) || 'sans-serif', letterSpacing: range(v.letterSpacing, -100, 1000, 0),
        ...(v.bold === true ? { bold: true } : {}), ...(v.italic === true ? { italic: true } : {}),
        ...(v.align === 'center' || v.align === 'right' || v.align === 'left' ? { align: v.align } : {}),
        ...(finite(v.lineHeight) ? { lineHeight: range(v.lineHeight, 0.5, 5, 1.2) } : {}),
        ...(v.mirrored === true ? { mirrored: true } : {}),
      };
    case 'image': {
      const url = str(v.dataUrl);
      if (!nums('x', 'y', 'width', 'height') || n('width') <= 0 || n('height') <= 0 || !url.startsWith('data:image/')) return null;
      return {
        ...base, kind: 'image', x: n('x'), y: n('y'), width: n('width'), height: n('height'), dataUrl: url,
        naturalWidth: range(v.naturalWidth, 1, LIMIT, 1), naturalHeight: range(v.naturalHeight, 1, LIMIT, 1),
        dither: pick(v.dither, DITHERS, 'jarvis'), dpi: range(v.dpi, 25, 1200, 200),
        contrast: range(v.contrast, -100, 100, 0), brightness: range(v.brightness, -100, 100, 0),
        gamma: range(v.gamma, 0.2, 3, 1), invert: v.invert === true, threshold: range(v.threshold, 0, 255, 128),
        ...(v.flipX === true ? { flipX: true } : {}), ...(v.flipY === true ? { flipY: true } : {}),
      };
    }
    default:
      return null;
  }
}

/** Grænser for lagenes tal; uden for dem er værdien skrot eller farlig. */
const LAYER_LIMITS = {
  speed: [1, 100000], power: [0, 100], minPower: [0, 100], passes: [1, 100], zStep: [-100, 100],
  lineInterval: [0.02, 10], fillAngle: [-360, 360], overscan: [0, 20], kerf: [-2, 2],
  tabSpacing: [1, LIMIT], tabSize: [0, 100], tabCount: [0, 100], leadIn: [0, 100], order: [-1000, 1000],
} as const;

function subLayer(v: unknown, base: LayerConfig): SubLayerOp | null {
  if (!isObj(v)) return null;
  const take = (k: keyof typeof LAYER_LIMITS & keyof SubLayerOp) => range(v[k], LAYER_LIMITS[k][0], LAYER_LIMITS[k][1], base[k] as number);
  return {
    id: str(v.id) || uid(), mode: pick(v.mode, MODES, base.mode), speed: take('speed'), power: take('power'), passes: take('passes'),
    lineInterval: take('lineInterval'), fillAngle: take('fillAngle'), overscan: take('overscan'), kerf: take('kerf'),
    airAssist: typeof v.airAssist === 'boolean' ? v.airAssist : base.airAssist,
  };
}

function readLayers(v: unknown, messages: string[]): Record<number, LayerConfig> {
  const layers = createDefaultLayers();
  if (!isObj(v)) return layers;
  let repaired = 0;
  for (const [key, raw] of Object.entries(v)) {
    const base = layers[Number(key)];
    if (!base || !isObj(raw)) continue;
    const next: LayerConfig = {
      ...base,
      name: str(raw.name, base.name),
      color: /^#[0-9a-f]{3,8}$/i.test(str(raw.color)) ? (raw.color as string) : base.color,
      mode: pick(raw.mode, MODES, base.mode),
    };
    for (const k of Object.keys(LAYER_LIMITS) as (keyof typeof LAYER_LIMITS)[]) {
      if (raw[k] === undefined) continue;
      const [lo, hi] = LAYER_LIMITS[k];
      const value = range(raw[k], lo, hi, base[k] ?? lo);
      if (value !== raw[k]) repaired++;
      next[k] = value;
    }
    for (const k of ['airAssist', 'output', 'show', 'tabsEnabled'] as const) if (typeof raw[k] === 'boolean') next[k] = raw[k];
    // Hjælpelagene må aldrig kunne skæres.
    if (base.isTool) next.output = false;
    if (Array.isArray(raw.subLayers)) next.subLayers = raw.subLayers.map((s) => subLayer(s, next)).filter((s): s is SubLayerOp => s !== null);
    layers[base.id] = next;
  }
  if (repaired) messages.push('Nogle lagindstillinger var ugyldige og er sat til gyldige værdier. Kontrollér hastighed og effekt.');
  return layers;
}

/** Indstillinger: kun kendte felter med samme type som standardværdien. */
function merge<T extends object>(defaults: T, v: unknown, extra: Record<string, 'number' | 'boolean' | 'string'>): T {
  const out = { ...defaults } as Obj;
  if (!isObj(v)) return out as T;
  const types: Record<string, string> = { ...Object.fromEntries(Object.entries(defaults).map(([k, d]) => [k, typeof d])), ...extra };
  for (const [k, type] of Object.entries(types)) {
    const value = v[k];
    if (type === 'number' ? finite(value) : typeof value === type) out[k] = value;
  }
  return out as T;
}

/** Bruges både til filer og til det automatisk gemte projekt i browseren. */
export function sanitizeProject(data: unknown): ProjectReadResult {
  if (!isObj(data) || data.format !== 'kerfbound-v2' || !Array.isArray(data.shapes)) {
    if (isObj(data) && data.format === 'kerfbound-backup-v1') throw new Error('Det er en sikkerhedskopi, ikke et projekt. Hent den under Indstillinger.');
    throw new Error('Filen er ikke et Kerfbound-projekt.');
  }
  const messages: string[] = [];
  const shapes: CadShape[] = [];
  const ids = new Set<string>();
  let skipped = 0, moved = 0;
  for (const raw of data.shapes) {
    const s = shape(raw, 0);
    if (!s) {
      skipped++;
      continue;
    }
    if (isObj(raw) && raw.layerId !== s.layerId) moved++;
    if (ids.has(s.id)) s.id = uid();
    ids.add(s.id);
    shapes.push(s);
  }
  if (skipped) messages.push(`${plural(skipped, 'figur var beskadiget eller ukendt', 'figurer var beskadigede eller ukendte')} og er udeladt. Kontrollér tegningen, før du skærer.`);
  if (moved) messages.push(`${plural(moved, 'figur havde', 'figurer havde')} et ukendt lag og ligger nu på C00.`);
  return {
    project: {
      format: 'kerfbound-v2',
      name: str(data.name).trim() || 'Uden navn',
      mode: data.mode === 'vinyl' ? 'vinyl' : 'laser',
      shapes,
      layers: readLayers(data.layers, messages),
      vinyl: merge<VinylConfig>(DEFAULT_VINYL_CONFIG, data.vinyl, {
        bladeOffset: 'number', weedingLines: 'boolean', weedingVertical: 'boolean', foilPricePerSqm: 'number',
        rollLengthCm: 'number', colorFilter: 'number', tileOverlap: 'number',
      }),
      laserOptions: merge<LaserJobOptions>(DEFAULT_LASER_OPTIONS, data.laserOptions, {
        cutSelectedOnly: 'boolean', rotaryEnabled: 'boolean', rotaryRollerMm: 'number', rotaryObjectMm: 'number',
      }),
      ...(typeof data.notes === 'string' && data.notes ? { notes: data.notes } : {}),
    },
    messages,
  };
}

export function readProject(text: string): ProjectReadResult {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) throw new Error('Projektfilen er tom.');
  let data: unknown;
  try {
    data = JSON.parse(clean);
  } catch {
    throw new Error('Projektfilen er afbrudt eller beskadiget og kan ikke læses. Prøv en tidligere udgave.');
  }
  return sanitizeProject(data);
}

export function writeProject(project: Omit<KerfboundProject, 'format'>): string {
  return JSON.stringify(sanitizeProject({ ...project, format: 'kerfbound-v2' }).project, null, 2);
}
