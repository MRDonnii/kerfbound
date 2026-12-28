// Billeder: gråtoner og dithering (rene funktioner, kører også i en Web Worker) samt indlæsning i browseren.
import { DitherMode, ImageShape, Point } from './types';

export interface DitherOptions {
  dither: DitherMode;
  contrast: number;
  brightness: number;
  gamma: number;
  invert: boolean;
  threshold: number;
}

const imageCache = new Map<string, HTMLImageElement>();

export function getLoadedImage(dataUrl: string, onLoad?: () => void): HTMLImageElement | null {
  const existing = imageCache.get(dataUrl);
  if (existing && existing.complete && existing.naturalWidth > 0) return existing;
  if (!existing) {
    const img = new Image();
    img.onload = () => onLoad?.();
    img.src = dataUrl;
    imageCache.set(dataUrl, img);
  }
  return null;
}

export function loadImageAsync(dataUrl: string): Promise<HTMLImageElement> {
  const existing = imageCache.get(dataUrl);
  if (existing && existing.complete && existing.naturalWidth > 0) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      imageCache.set(dataUrl, img);
      resolve(img);
    };
    img.onerror = () => reject(new Error('Kunne ikke indlæse billedet'));
    img.src = dataUrl;
  });
}

/** RGBA-punkter, fx fra canvas.getImageData. */
export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface ImagePlacement {
  /** Det drejede billedes ydre mål på tegnefladen. */
  minX: number;
  minY: number;
  cols: number;
  rows: number;
  stepX: number;
  stepY: number;
}

/** Gitteret, et (drejet) billede rastreres i: vandrette linjer i bordets retning. */
export function placeImage(shape: ImageShape, stepX: number, stepY: number): ImagePlacement {
  const rad = (shape.rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
  const w = shape.width * c + shape.height * s;
  const h = shape.width * s + shape.height * c;
  const cols = Math.max(1, Math.round(w / stepX));
  const rows = Math.max(1, Math.round(h / stepY));
  return {
    minX: shape.x + shape.width / 2 - w / 2,
    minY: shape.y + shape.height / 2 - h / 2,
    cols,
    rows,
    stepX: w / cols,
    stepY: h / rows,
  };
}

/**
 * Regner billedet om til »mørke« 0..255 (255 = fuld effekt), én linje ad gangen, med drejning,
 * spejling og dithering. Gennemsigtige punkter er altid 0, også når billedet vendes negativt.
 */
export function ditherImage(
  shape: ImageShape,
  pixels: PixelBuffer,
  place: ImagePlacement,
  row: (index: number, darkness: Uint8Array) => void
): void {
  const { cols, rows } = place;
  const { data, width: sw, height: sh } = pixels;
  const rad = (shape.rotation * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = shape.x + shape.width / 2, cy = shape.y + shape.height / 2;
  const contrast = (259 * (shape.contrast + 255)) / (255 * (259 - shape.contrast));
  const invGamma = 1 / Math.max(0.1, shape.gamma || 1);
  const tone = new Uint8ClampedArray(256);
  for (let lum = 0; lum < 256; lum++) {
    let v = Math.max(0, Math.min(255, contrast * (lum + shape.brightness - 128) + 128));
    v = Math.pow(v / 255, invGamma) * 255;
    tone[lum] = shape.invert ? 255 - v : v;
  }

  const kernel = KERNELS[shape.dither];
  // Lysheden for den aktuelle linje og de to næste, som fejlen spredes til.
  const buf = [new Float32Array(cols), new Float32Array(cols), new Float32Array(cols)];
  const clear = [new Uint8Array(cols), new Uint8Array(cols), new Uint8Array(cols)];

  const load = (y: number, into: number) => {
    const py = place.minY + (y + 0.5) * place.stepY - cy;
    for (let x = 0; x < cols; x++) {
      const px = place.minX + (x + 0.5) * place.stepX - cx;
      let u = (px * cos + py * sin) / shape.width + 0.5;
      let v = (py * cos - px * sin) / shape.height + 0.5;
      let alpha = 0;
      let lum = 0;
      if (u >= 0 && u < 1 && v >= 0 && v < 1) {
        if (shape.flipX) u = 1 - u;
        if (shape.flipY) v = 1 - v;
        const fx = Math.max(0, Math.min(sw - 1, u * sw - 0.5));
        const fy = Math.max(0, Math.min(sh - 1, v * sh - 0.5));
        const x0 = fx | 0, y0 = fy | 0;
        const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
        const tx = fx - x0, ty = fy - y0;
        const add = (ix: number, iy: number, w: number) => {
          const i = (iy * sw + ix) * 4;
          const a = (data[i + 3] / 255) * w;
          alpha += a;
          lum += (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) * a;
        };
        add(x0, y0, (1 - tx) * (1 - ty));
        add(x1, y0, tx * (1 - ty));
        add(x0, y1, (1 - tx) * ty);
        add(x1, y1, tx * ty);
      }
      const transparent = alpha < 0.5;
      clear[into][x] = transparent ? 1 : 0;
      // Delvis gennemsigtighed svækker mørket; hvidt (255) er »ingen laser«.
      buf[into][x] = transparent ? 255 : 255 - (255 - tone[Math.round(lum / alpha)]) * Math.min(1, alpha);
    }
  };

  for (let i = 0; i < 3; i++) if (i < rows) load(i, i);
  const out = new Uint8Array(cols);
  for (let y = 0; y < rows; y++) {
    const line = buf[0], empty = clear[0];
    const rtl = y % 2 === 1;
    for (let xi = 0; xi < cols; xi++) {
      const x = rtl ? cols - 1 - xi : xi;
      if (empty[x]) out[x] = 0;
      else if (shape.dither === 'grayscale') out[x] = Math.round(255 - line[x]);
      else if (shape.dither === 'threshold') out[x] = line[x] < shape.threshold ? 255 : 0;
      else if (shape.dither === 'halftone') out[x] = line[x] < ((BAYER[y & 3][x & 3] + 0.5) / 16) * 255 ? 255 : 0;
      else {
        const value = line[x] < 128 ? 0 : 255;
        out[x] = 255 - value;
        const err = (line[x] - value) / kernel!.div;
        for (const [dx, dy, w] of kernel!.taps) {
          const nx = x + (rtl ? -dx : dx);
          if (nx >= 0 && nx < cols && y + dy < rows) buf[dy][nx] += err * w;
        }
      }
    }
    row(y, out);
    buf.push(buf.shift()!);
    clear.push(clear.shift()!);
    if (y + 3 < rows) load(y + 3, 2);
  }
}

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const KERNELS: Partial<Record<DitherMode, { div: number; taps: [number, number, number][] }>> = {
  floyd: { div: 16, taps: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
  jarvis: {
    div: 48,
    taps: [
      [1, 0, 7], [2, 0, 5],
      [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3],
      [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1],
    ],
  },
  stucki: {
    div: 42,
    taps: [
      [1, 0, 8], [2, 0, 4],
      [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2],
      [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1],
    ],
  },
  atkinson: { div: 8, taps: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]] },
};

/** Henter billedets punkter i den opløsning, jobbet skal bruge (aldrig større end originalen). */
export async function loadImagePixels(dataUrl: string, width: number, height: number): Promise<PixelBuffer> {
  const img = await loadImageAsync(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.min(4096, img.naturalWidth, Math.round(width)));
  canvas.height = Math.max(1, Math.min(4096, img.naturalHeight, Math.round(height)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data };
}

// Skærmbilledet på tegnefladen: spejling er med, drejningen lægger tegnefladen selv på.
const ditherPreviewCache = new Map<string, HTMLCanvasElement>();
const imageIds = new Map<string, number>();

export function getDitheredPreviewCanvas(shape: ImageShape, onReady?: () => void): HTMLCanvasElement | null {
  let imageId = imageIds.get(shape.dataUrl);
  if (imageId === undefined) imageIds.set(shape.dataUrl, (imageId = imageIds.size));
  const key = [
    imageId, shape.width / shape.height, shape.dither, shape.contrast, shape.brightness,
    shape.gamma, shape.invert, shape.threshold, shape.flipX, shape.flipY,
  ].join('|');
  const cached = ditherPreviewCache.get(key);
  if (cached) return cached;

  const img = getLoadedImage(shape.dataUrl, onReady);
  if (!img) return null;

  const maxDim = 260;
  const aspect = shape.width / Math.max(0.01, shape.height);
  const cols = aspect >= 1 ? maxDim : Math.max(20, Math.round(maxDim * aspect));
  const rows = aspect >= 1 ? Math.max(20, Math.round(maxDim / aspect)) : maxDim;
  const source = document.createElement('canvas');
  source.width = cols;
  source.height = rows;
  const sctx = source.getContext('2d', { willReadFrequently: true })!;
  sctx.drawImage(img, 0, 0, cols, rows);
  const pixels = { width: cols, height: rows, data: sctx.getImageData(0, 0, cols, rows).data };

  const c = document.createElement('canvas');
  c.width = cols;
  c.height = rows;
  const ctx = c.getContext('2d')!;
  const imgData = ctx.createImageData(cols, rows);
  const upright = { ...shape, rotation: 0 };
  ditherImage(upright, pixels, placeImage(upright, shape.width / cols, shape.height / rows), (y, dark) => {
    for (let x = 0; x < dark.length && x < cols; x++) {
      const i = (y * cols + x) * 4;
      imgData.data.set([248, 250, 252, dark[x]], i);
    }
  });
  ctx.putImageData(imgData, 0, 0);

  if (ditherPreviewCache.size > 24) ditherPreviewCache.clear();
  ditherPreviewCache.set(key, c);
  return c;
}

/**
 * Klipper billedet efter en lukket figur (med huller). Uden for figuren bliver det gennemsigtigt,
 * så der ikke kommer laser dér.
 */
export async function maskImageWithPolylines(
  image: ImageShape,
  maskPolys: { points: Point[]; closed: boolean }[]
): Promise<string> {
  const img = await loadImageAsync(image.dataUrl);
  const w = Math.min(4096, img.naturalWidth);
  const h = Math.min(4096, img.naturalHeight);
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const ctx = off.getContext('2d')!;

  // Figuren regnes tilbage til billedets egne punkter (uden drejning og spejling).
  const rad = (image.rotation * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = image.x + image.width / 2, cy = image.y + image.height / 2;
  ctx.beginPath();
  for (const poly of maskPolys) {
    if (poly.points.length < 3) continue;
    poly.points.forEach((p, idx) => {
      let u = ((p.x - cx) * cos + (p.y - cy) * sin) / Math.max(0.01, image.width) + 0.5;
      let v = ((p.y - cy) * cos - (p.x - cx) * sin) / Math.max(0.01, image.height) + 0.5;
      if (image.flipX) u = 1 - u;
      if (image.flipY) v = 1 - v;
      if (idx === 0) ctx.moveTo(u * w, v * h);
      else ctx.lineTo(u * w, v * h);
    });
    ctx.closePath();
  }
  ctx.clip('evenodd');
  ctx.drawImage(img, 0, 0, w, h);
  return off.toDataURL('image/png');
}

// 4-point Perspective Rectification (Homography) for laser bed camera overlay
export function warpCameraImageWithQuad(
  img: HTMLImageElement,
  quad: [Point, Point, Point, Point],
  outW = 480,
  outH = 272
): HTMLCanvasElement {
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = img.naturalWidth;
  srcCanvas.height = img.naturalHeight;
  const sCtx = srcCanvas.getContext('2d')!;
  sCtx.drawImage(img, 0, 0);
  const srcData = sCtx.getImageData(0, 0, srcCanvas.width, srcCanvas.height);

  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = outW;
  dstCanvas.height = outH;
  const dCtx = dstCanvas.getContext('2d')!;
  const dstData = dCtx.createImageData(outW, outH);

  // Bilinear quad mapping from normalized (u,v) in [0,1]^2 to quad [TL, TR, BR, BL]
  const [tl, tr, br, bl] = quad.map((p) => ({
    x: p.x * srcCanvas.width,
    y: p.y * srcCanvas.height,
  }));

  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  const sd = srcData.data;
  const dd = dstData.data;

  for (let y = 0; y < outH; y++) {
    const v = y / (outH - 1);
    const iv = 1 - v;
    for (let x = 0; x < outW; x++) {
      const u = x / (outW - 1);
      const iu = 1 - u;
      const sx = Math.round(iu * iv * tl.x + u * iv * tr.x + u * v * br.x + iu * v * bl.x);
      const sy = Math.round(iu * iv * tl.y + u * iv * tr.y + u * v * br.y + iu * v * bl.y);
      if (sx >= 0 && sx < sw && sy >= 0 && sy < sh) {
        const si = (sy * sw + sx) * 4;
        const di = (y * outW + x) * 4;
        dd[di] = sd[si];
        dd[di + 1] = sd[si + 1];
        dd[di + 2] = sd[si + 2];
        dd[di + 3] = 255;
      }
    }
  }
  dCtx.putImageData(dstData, 0, 0);
  return dstCanvas;
}
