// Kamerakalibrering fra localStorage samt rigtig 3×3 perspektiv-homografi til 4-punkts opretning.
import type { CameraCalibration, Point } from '../types';

export const CAMERA_CAL_KEY = 'kerfbound-camera-cal-v1';

export const DEFAULT_CAMERA_CAL: CameraCalibration = {
  opacity: 0.45,
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  flipX: false,
  flipY: false,
  quad: null,
};

function finite(n: unknown, fallback: number, min: number, max: number): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function readCameraCalibration(): { raw: string; cal: CameraCalibration } {
  let raw = '';
  try {
    raw = localStorage.getItem(CAMERA_CAL_KEY) ?? '';
  } catch {
    return { raw: '', cal: DEFAULT_CAMERA_CAL };
  }
  if (!raw) return { raw, cal: DEFAULT_CAMERA_CAL };
  try {
    const parsed = JSON.parse(raw) as Partial<CameraCalibration>;
    const validQuad =
      Array.isArray(parsed.quad) &&
      parsed.quad.length === 4 &&
      parsed.quad.every((p) => p && typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y))
        ? (parsed.quad as [Point, Point, Point, Point])
        : null;
    return {
      raw,
      cal: {
        opacity: finite(parsed.opacity, DEFAULT_CAMERA_CAL.opacity, 0.05, 1),
        offsetX: finite(parsed.offsetX, 0, -2000, 2000),
        offsetY: finite(parsed.offsetY, 0, -2000, 2000),
        scaleX: finite(parsed.scaleX, 1, 0.25, 4),
        scaleY: finite(parsed.scaleY, 1, 0.25, 4),
        flipX: Boolean(parsed.flipX),
        flipY: Boolean(parsed.flipY),
        quad: validQuad,
      },
    };
  } catch {
    return { raw, cal: DEFAULT_CAMERA_CAL };
  }
}

/** Løser et 8×8 lineært ligningssystem med delvis pivotering til homografi-matrixen. */
function solve8(matrix: number[][], rhs: number[]): number[] | null {
  const n = 8;
  const a = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-10) return null;
    if (pivot !== col) [a[col], a[pivot]] = [a[pivot], a[col]];
    const div = a[col][col];
    for (let j = col; j <= n; j++) a[col][j] /= div;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let j = col; j <= n; j++) a[row][j] -= factor * a[col][j];
    }
  }
  return a.map((row) => row[n]);
}

/** Homografi fra enhedskvadratet (0..1, 0..1) til kildens 4 hjørner i pixels (NV, NØ, SØ, SV). */
function computeHomography(dst: [Point, Point, Point, Point], src: [Point, Point, Point, Point]): number[] | null {
  const m: number[][] = [];
  const rhs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = dst[i];
    const { x: u, y: v } = src[i];
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    rhs.push(u);
    m.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(v);
  }
  const h = solve8(m, rhs);
  return h ? [...h, 1] : null;
}

let cachedKey = '';
let cachedCanvas: HTMLCanvasElement | null = null;

/** Opretter et skråt kamerabillede via rigtig perspektiv-homografi og cacher resultatet. */
export function warpCameraQuad(img: HTMLImageElement, quad: [Point, Point, Point, Point], outW = 640, outH = 360): HTMLCanvasElement | null {
  const key = `${img.src}|${outW}x${outH}|${quad.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(';')}`;
  if (key === cachedKey && cachedCanvas) return cachedCanvas;

  const sw = img.naturalWidth;
  const sh = img.naturalHeight;
  if (!sw || !sh) return null;

  const h = computeHomography(
    [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }],
    [
      { x: quad[0].x * sw, y: quad[0].y * sh },
      { x: quad[1].x * sw, y: quad[1].y * sh },
      { x: quad[2].x * sw, y: quad[2].y * sh },
      { x: quad[3].x * sw, y: quad[3].y * sh },
    ]
  );
  if (!h) return null;

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!sCtx) return null;
  sCtx.drawImage(img, 0, 0);
  const sd = sCtx.getImageData(0, 0, sw, sh).data;

  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dCtx = dstCanvas.getContext('2d');
  if (!dCtx) return null;
  const imgData = dCtx.createImageData(outW, outH);
  const dd = imgData.data;

  for (let y = 0; y < outH; y++) {
    const v = outH > 1 ? y / (outH - 1) : 0;
    for (let x = 0; x < outW; x++) {
      const u = outW > 1 ? x / (outW - 1) : 0;
      const denom = h[6] * u + h[7] * v + h[8];
      if (Math.abs(denom) < 1e-8) continue;
      const fx = (h[0] * u + h[1] * v + h[2]) / denom;
      const fy = (h[3] * u + h[4] * v + h[5]) / denom;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      if (x0 < 0 || y0 < 0 || x0 >= sw || y0 >= sh) continue;
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const tx = fx - x0;
      const ty = fy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const di = (y * outW + x) * 4;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      dd[di] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
      dd[di + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
      dd[di + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
      dd[di + 3] = 255;
    }
  }
  dCtx.putImageData(imgData, 0, 0);
  cachedKey = key;
  cachedCanvas = dstCanvas;
  return dstCanvas;
}
