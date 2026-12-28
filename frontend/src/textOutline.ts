// Bogstavernes rigtige omrids fra serveren. Skærm, forhåndsvisning og skæring bruger de samme.
import { api, TextOutlineRequest, TextOutlineResponse } from './api';
import { CadShape, Point, TextShape } from './types';

const cache = new Map<string, TextOutlineResponse>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const MAX_CACHED = 500;

function request(shape: TextShape): TextOutlineRequest {
  return {
    text: shape.text,
    family: shape.fontFamily,
    size: shape.fontSize,
    bold: Boolean(shape.bold),
    italic: Boolean(shape.italic),
    letter_spacing: shape.letterSpacing || 0,
    line_height: shape.lineHeight || 1.2,
    align: shape.align || 'left',
  };
}

const keyOf = (shape: TextShape) => JSON.stringify(Object.values(request(shape)));

/** Gemmer et omrids, der allerede er hentet (fx sendt med til en baggrundstråd). */
export function primeTextOutline(shape: TextShape, outline: TextOutlineResponse): void {
  if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
  cache.set(keyOf(shape), outline);
  listeners.forEach((cb) => cb());
}

export function getTextOutline(shape: TextShape): TextOutlineResponse | null {
  return cache.get(keyOf(shape)) ?? null;
}

export function subscribeTextOutlines(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function fetchOutline(shape: TextShape): Promise<void> {
  const key = keyOf(shape);
  let job = pending.get(key);
  if (!job) {
    job = api
      .textOutlines(request(shape))
      .then((outline) => primeTextOutline(shape, outline))
      .finally(() => pending.delete(key));
    pending.set(key, job);
  }
  return job;
}

/**
 * Henter manglende omrids for alle tekster. `failed` er de tekster, der ikke kan skæres:
 * serveren svarede ikke, eller ingen tegn kunne tegnes.
 */
export async function ensureTextOutlines(shapes: CadShape[]): Promise<{ failed: TextShape[] }> {
  const texts = shapes.filter((s): s is TextShape => s.kind === 'text' && s.text.trim() !== '');
  await Promise.all(texts.filter((s) => !getTextOutline(s)).map((s) => fetchOutline(s).catch(() => {})));
  return { failed: texts.filter((s) => !getTextOutline(s)?.contours.length) };
}

/** Tekstboksens mål. Skønnes, indtil serveren har svaret, så teksten kan markeres. */
export function textBox(shape: TextShape): { width: number; height: number } {
  const outline = getTextOutline(shape);
  if (outline) return { width: outline.width, height: outline.height };
  const lines = shape.text.split('\n');
  const chars = Math.max(1, ...lines.map((l) => Array.from(l).length));
  return { width: chars * shape.fontSize * 0.6, height: lines.length * shape.fontSize * (shape.lineHeight || 1.2) };
}

/** Konturerne på tegnefladen før drejning. Tom liste, hvis omridset mangler – aldrig en kasse. */
export function textContours(shape: TextShape): Point[][] {
  const outline = getTextOutline(shape);
  if (!outline) return [];
  return outline.contours.map((contour) =>
    contour.map(([x, y]) => ({ x: shape.x + (shape.mirrored ? outline.width - x : x), y: shape.y + y }))
  );
}
