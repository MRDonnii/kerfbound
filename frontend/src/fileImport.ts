// Skærmens eneste indgang til at hente tegninger og billeder ind.
import type { CadShape, LayerConfig } from './types';
import { getShapeBounds, moveShape, uid } from './geometry/shapes';
import { parseSvg } from './geometry/svgImport';
import { parseDxf } from './dxf';
import { parseGcode, parseHpgl, parseLightBurn } from './importers';
import {
  base64Encode, danish, IMAGE_DEFAULTS, imageInfo, ImportError, MAX_SHAPES, ParseCtx, ParsedFile, plural,
} from './importGeom';

const DRAWING_EXTENSIONS = '.svg,.dxf,.lbrn2,.lbrn,.plt,.hpgl,.gcode,.nc,.gc,.ngc';
const IMAGE_EXTENSIONS = '.png,.jpg,.jpeg,.webp,.bmp,.gif';

/**
 * iPad og iPhone gråtoner filer, hvis endelse de ikke kender (.dxf, .lbrn2, .gcode, .kerfbound …),
 * så dér begrænses filvælgeren slet ikke, og filen kontrolleres i stedet efter valget.
 */
export function acceptFor(extensions: string, userAgent: string, touchPoints: number): string {
  const apple = /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  return apple ? '' : extensions;
}
const accept = (extensions: string) =>
  acceptFor(extensions, globalThis.navigator?.userAgent ?? '', globalThis.navigator?.maxTouchPoints ?? 0);

export const ACCEPT = accept(`${DRAWING_EXTENSIONS},${IMAGE_EXTENSIONS},image/*`);
export const ACCEPT_PROJECT = accept('.kerfbound,.json,application/json');
export const ACCEPT_LIBRARY = accept('.clb,.xml');

const MAX_TEXT_BYTES = 30e6;
const MAX_IMAGE_BYTES = 40e6;
/** Afstand til bordets kant og mellem importerede emner. */
const MARGIN = 5;
const SAFE_EDGE = 3;

export interface ImportContext extends ParseCtx {
  existing: CadShape[];
}

export interface ImportResult {
  /** Kun de nye figurer, placeret på bordet. */
  shapes: CadShape[];
  layerPatches: Record<number, Partial<LayerConfig>>;
  messages: string[];
  errors: string[];
}

export type FileKind = 'svg' | 'dxf' | 'lbrn' | 'clb' | 'hpgl' | 'gcode' | 'image' | 'project' | 'heic' | 'pdf' | 'dwg' | 'zip' | 'unknown';

const BY_EXTENSION: Record<string, FileKind> = {
  svg: 'svg', dxf: 'dxf', lbrn: 'lbrn', lbrn2: 'lbrn', clb: 'clb', plt: 'hpgl', hpgl: 'hpgl', hpg: 'hpgl', gcode: 'gcode', nc: 'gcode', gc: 'gcode', ngc: 'gcode',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', bmp: 'image', gif: 'image', kerfbound: 'project', heic: 'heic', heif: 'heic',
  pdf: 'pdf', ai: 'pdf', eps: 'pdf', ps: 'pdf', dwg: 'dwg', zip: 'zip',
};

/** Indholdet vejer tungest; endelsen bruges, når indholdet ikke afgør det. */
export function detectKind(name: string, bytes: Uint8Array): FileKind {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  const ext = BY_EXTENSION[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'unknown';
  if (imageInfo(bytes)) return 'image';
  if (ascii(4, 8) === 'ftyp' && /hei|hev|mif1|msf1|avif/.test(ascii(8, 12))) return 'heic';
  const head = decode(bytes.subarray(0, 16384)).replace(/^\uFEFF/, '').trimStart();
  if (/^(%PDF|%!PS)/.test(head)) return 'pdf';
  if (/^AC10\d\d/.test(head)) return 'dwg';
  if (head.startsWith('PK\x03\x04')) return 'zip';
  if (head.startsWith('AutoCAD Binary DXF')) return 'dxf';
  if (head.startsWith('<')) {
    if (/<LightBurnProject[\s>]/.test(head)) return 'lbrn';
    if (/<LightBurnLibrary[\s>]/.test(head)) return 'clb';
    if (/<(svg:)?svg[\s>]/.test(head) || /<!DOCTYPE svg/i.test(head)) return 'svg';
    return ext;
  }
  if (head.startsWith('{')) return /"kerfbound-|"format"/.test(head) || ext === 'project' ? 'project' : ext;
  // Linjeskift gøres ens først, så mønstret ikke kan løbe løbsk på mange kommentarlinjer.
  if (/^(999[ \t]*\n[^\n]*\n[ \t]*)*0[ \t]*\n[ \t]*SECTION/.test(head.replace(/\r\n?/g, '\n'))) return 'dxf';
  if (head.includes('\0')) return 'unknown';
  if (/^(IN|DF)\s*[;\r\n]|^(\s*(PU|PD|PA|SP|VS|IP|SC)[-\d\s,.]*;){2}/.test(head)) return 'hpgl';
  if (/^\s*(G0?[0-3]|G2[01]|G9[01]|M0?[345])(?!\d)/m.test(head)) return 'gcode';
  return ext;
}

function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    // stream: et tegn, der er skåret over sidst i udsnittet, er ikke en fejl.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
  } catch {
    // Ældre CAD- og plotterprogrammer skriver æøå i Windows' tegnsæt.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const REFUSED: Partial<Record<FileKind, string>> = {
  heic: 'er et HEIC-billede fra iPhone, som ikke kan læses. Gem eller del det som JPG (på telefonen: Indstillinger > Kamera > Formater > Mest kompatibel).',
  pdf: 'er en PDF-, AI- eller EPS-fil, som ikke kan læses. Gem tegningen som SVG eller DXF.',
  dwg: 'er en DWG-fil, som ikke kan læses. Gem tegningen som DXF.',
  zip: 'er en pakket fil. Pak den ud, og importér filen indeni.',
  project: 'er et Kerfbound-projekt. Åbn det med Fil > Åbn projekt.',
  clb: 'er et materialebibliotek. Hent det ind under Materialer.',
  unknown: 'har et format, der ikke kendes. Brug SVG, DXF, LightBurn, PLT/HPGL, G-code, PNG eller JPG.',
};

function imageFile(bytes: Uint8Array, base: string, ctx: ParseCtx): ParsedFile {
  const info = imageInfo(bytes);
  if (!info) throw new ImportError('er ikke et billede, der kan læses. Brug PNG, JPG, WEBP, GIF eller BMP.');
  const long = Math.min(140, 0.8 * Math.min(ctx.bedWidth, ctx.bedHeight));
  const f = long / Math.max(info.width, info.height);
  return {
    shapes: [{
      ...IMAGE_DEFAULTS, id: uid(), name: base, kind: 'image', layerId: ctx.activeLayerId, rotation: 0, x: 0, y: 0,
      width: info.width * f, height: info.height * f, dataUrl: `data:${info.mime};base64,${base64Encode(bytes)}`,
      naturalWidth: info.width, naturalHeight: info.height,
    }],
    messages: [],
    position: 'free',
  };
}

async function readFile(file: File, ctx: ImportContext): Promise<ParsedFile> {
  if (!file.size) throw new ImportError('er tom.');
  if (file.size > MAX_IMAGE_BYTES) throw new ImportError(`er for stor (${danish(file.size / 1e6)} MB). Højst ${MAX_IMAGE_BYTES / 1e6} MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = detectKind(file.name, bytes);
  const refused = REFUSED[kind];
  if (refused) throw new ImportError(refused);
  const base = file.name.normalize('NFC').replace(/\.[^.]*$/, '') || file.name;
  if (kind === 'image') return imageFile(bytes, base, ctx);
  if (bytes.length > MAX_TEXT_BYTES) {
    throw new ImportError(`er for stor (${danish(bytes.length / 1e6)} MB). Højst ${MAX_TEXT_BYTES / 1e6} MB for tegninger. Forenkl eller del den op.`);
  }
  const text = decode(bytes).replace(/^\uFEFF/, '');
  if (!text.trim()) throw new ImportError('er tom.');
  const parse = { svg: parseSvg, dxf: parseDxf, lbrn: parseLightBurn, hpgl: parseHpgl, gcode: parseGcode };
  return parse[kind as keyof typeof parse](text, ctx);
}

interface Box { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number }

function boundsOf(shapes: CadShape[]): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of shapes) {
    const b = getShapeBounds(s);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

const overlaps = (a: Box, b: Box, gap: number) =>
  a.minX < b.maxX + gap - 1e-6 && a.maxX > b.minX - gap + 1e-6 && a.minY < b.maxY + gap - 1e-6 && a.maxY > b.minY - gap + 1e-6;

/** En ledig plads ved siden af det optagede: til højre, under, til venstre, over, ellers første ledige felt. */
function freeSpot(w: number, h: number, taken: Box[], bedW: number, bedH: number): { x: number; y: number } | null {
  const all: Box = taken.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), width: 0, height: 0,
  }));
  const fits = (x: number, y: number) =>
    x >= MARGIN - 1e-6 && y >= MARGIN - 1e-6 && x + w <= bedW - MARGIN + 1e-6 && y + h <= bedH - MARGIN + 1e-6 &&
    !taken.some((t) => overlaps({ minX: x, minY: y, maxX: x + w, maxY: y + h, width: w, height: h }, t, MARGIN));
  const clampX = (x: number) => Math.max(MARGIN, Math.min(x, bedW - MARGIN - w));
  const clampY = (y: number) => Math.max(MARGIN, Math.min(y, bedH - MARGIN - h));
  const near: [number, number][] = [
    [all.maxX + MARGIN, clampY(all.minY)],
    [clampX(all.minX), all.maxY + MARGIN],
    [all.minX - MARGIN - w, clampY(all.minY)],
    [clampX(all.minX), all.minY - MARGIN - h],
  ];
  for (const [x, y] of near) if (fits(x, y)) return { x, y };
  const step = Math.max(5, Math.min(bedW, bedH) / 80);
  for (let y = MARGIN; y + h <= bedH - MARGIN; y += step) {
    for (let x = MARGIN; x + w <= bedW - MARGIN; x += step) if (fits(x, y)) return { x, y };
  }
  return null;
}

interface Part { name: string; shapes: CadShape[]; box: Box }

/** Flere frie filer lægges i rækker ved siden af hinanden, så de kan flyttes som én samlet blok. */
function arrange(parts: Part[], maxWidth: number): CadShape[] {
  let x = 0, y = 0, row = 0;
  const out: CadShape[] = [];
  for (const p of parts) {
    if (x > 0 && x + p.box.width > maxWidth) {
      y += row + MARGIN;
      x = 0;
      row = 0;
    }
    out.push(...p.shapes.map((s) => moveShape(s, x - p.box.minX, y - p.box.minY)));
    x += p.box.width + MARGIN;
    row = Math.max(row, p.box.height);
  }
  return out;
}

export async function importFiles(files: File[], ctx: ImportContext): Promise<ImportResult> {
  const result: ImportResult = { shapes: [], layerPatches: {}, messages: [], errors: [] };
  const free: Part[] = [];
  const names: string[] = [];
  const { bedWidth, bedHeight } = ctx;
  const big: string[] = [];

  for (const file of files) {
    const name = `»${file.name.normalize('NFC')}«`;
    try {
      const parsed = await readFile(file, ctx);
      const shapes = parsed.shapes;
      if (!shapes.length) {
        result.errors.push(`${name} indeholder ingen figurer, der kan importeres.`);
        result.messages.push(...parsed.messages.map((m) => `${name}: ${m}`));
        continue;
      }
      if (result.shapes.length + free.reduce((n, p) => n + p.shapes.length, 0) + shapes.length > MAX_SHAPES) {
        throw new ImportError(`giver sammen med de andre filer over ${MAX_SHAPES} figurer. Importér den for sig, eller forenkl den.`);
      }
      const box = boundsOf(shapes);
      result.messages.push(`${name}: ${plural(shapes.length, 'figur', 'figurer')}, ${danish(box.width)} × ${danish(box.height)} mm.`);
      result.messages.push(...parsed.messages.map((m) => `${name}: ${m}`));
      if (box.width > bedWidth + 0.01 || box.height > bedHeight + 0.01) {
        big.push(`${name} er ${danish(box.width)} × ${danish(box.height)} mm og er større end bordet (${danish(bedWidth)} × ${danish(bedHeight)} mm). Målene er bevaret, så skalér eller del emnet, før du skærer.`);
      }
      Object.assign(result.layerPatches, parsed.layerPatches);
      const edge = parsed.position === 'exact' ? -0.01 : SAFE_EDGE;
      const onBed = box.minX >= edge && box.minY >= edge && box.maxX <= bedWidth - edge && box.maxY <= bedHeight - edge;
      if (parsed.position !== 'free' && onBed) {
        result.shapes.push(...shapes);
        names.push(name);
      } else {
        free.push({ name, shapes, box });
        if (parsed.position !== 'free') result.messages.push(`${name} lå uden for bordet og er flyttet ind på det.`);
      }
    } catch (err) {
      const why = err instanceof ImportError ? err.message : 'kunne ikke læses. Filen er måske beskadiget.';
      // Sætninger, der fortsætter filnavnet, begynder med lille; resten får et kolon.
      result.errors.push(/^[a-zæøå]/.test(why) ? `${name} ${why}` : `${name}: ${why}`);
    }
  }

  const positioned = result.shapes;
  if (positioned.length && ctx.existing.length && overlaps(boundsOf(positioned), boundsOf(ctx.existing), 0)) {
    result.messages.push('Importen ligger efter filens egne koordinater og overlapper det, der allerede er på bordet.');
  }
  if (free.length) {
    const block = arrange(free, bedWidth - 2 * MARGIN);
    const box = boundsOf(block);
    const solid = ctx.existing.concat(positioned);
    // Mange figurer måles samlet, så søgningen efter en ledig plads ikke tager for lang tid.
    const taken = !solid.length ? [] : solid.length > 300 ? [boundsOf(solid)] : solid.map((s) => boundsOf([s]));
    let spot: { x: number; y: number } | null = taken.length ? freeSpot(box.width, box.height, taken, bedWidth, bedHeight) : null;
    if (!spot) {
      // Midt på bordet; et emne, der er for stort, begynder ved maskinens nulpunkt forrest til venstre.
      spot = {
        x: box.width <= bedWidth ? (bedWidth - box.width) / 2 : 0,
        y: box.height <= bedHeight ? (bedHeight - box.height) / 2 : bedHeight - box.height,
      };
      if (taken.length) result.messages.push('Der er ikke plads ved siden af det, der er på bordet, så importen ligger oven i. Flyt den, før du skærer.');
    }
    const { x, y } = spot;
    result.shapes = positioned.concat(block.map((s) => moveShape(s, x - box.minX, y - box.minY)));
  }
  result.messages.push(...big);

  const changed = Object.keys(result.layerPatches).map(Number);
  const inUse = changed.filter((id) => ctx.existing.some((s) => s.layerId === id));
  if (inUse.length) {
    result.messages.push(`Filen har ændret indstillingerne på ${inUse.map((id) => ctx.layers[id]?.code ?? id).join(', ')}, som også bruges af figurer, der var der i forvejen. Kontrollér hastighed og effekt.`);
  }
  return result;
}

