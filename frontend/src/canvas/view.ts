// Udsnittet af tegnefladen: skærm = mm × scale + (x, y). Rene regnestykker.
import type { Bounds, Point } from '../types';

export interface View {
  scale: number;
  x: number;
  y: number;
}

/** Linealernes bredde i punkter. */
export const RULER = 22;
export const MIN_SCALE = 0.05;
export const MAX_SCALE = 80;
/** »100 %«: en millimeter fylder en CSS-millimeter. */
export const ACTUAL_SIZE = 96 / 25.4;

export const toScreen = (v: View, p: Point): Point => ({ x: p.x * v.scale + v.x, y: p.y * v.scale + v.y });
export const toMm = (v: View, p: Point): Point => ({ x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale });

const clampScale = (s: number) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));

/** Zoomer, så punktet `at` på skærmen bliver liggende. */
export function zoomAt(v: View, at: Point, factor: number): View {
  const scale = clampScale(v.scale * factor);
  const k = scale / v.scale;
  return { scale, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k };
}

/** Viser `box` midt på den del af fladen, der ikke dækkes af linealerne. */
export function fitView(box: Pick<Bounds, 'minX' | 'minY' | 'maxX' | 'maxY'>, width: number, height: number, margin = 20): View {
  const w = Math.max(1, width - RULER - margin * 2);
  const h = Math.max(1, height - RULER - margin * 2);
  const scale = clampScale(Math.min(w / Math.max(1, box.maxX - box.minX), h / Math.max(1, box.maxY - box.minY)));
  return {
    scale,
    x: RULER + (width - RULER) / 2 - ((box.minX + box.maxX) / 2) * scale,
    y: RULER + (height - RULER) / 2 - ((box.minY + box.maxY) / 2) * scale,
  };
}

/** Det mindste pæne mm-spring (1, 2, 5, 10 …), der fylder mindst `minPx` punkter. */
export function niceStep(scale: number, minPx: number): number {
  const raw = minPx / Math.max(scale, MIN_SCALE);
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].find((m) => m * power >= raw - 1e-9) ?? 10) * power;
}
