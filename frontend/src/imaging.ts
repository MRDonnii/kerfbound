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

// Compute 0..255 darkness map (0 = white/off, 255 = black/full power)
export function ditherToGrayscaleGrid(
  img: HTMLImageElement,
  cols: number,
  rows: number,
  opts: DitherOptions
): Uint8Array {
  const off = document.createElement('canvas');
  off.width = cols;
  off.height = rows;
  const ctx = off.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cols, rows);
  ctx.drawImage(img, 0, 0, cols, rows);
  const data = ctx.getImageData(0, 0, cols, rows).data;

  const buf = new Float32Array(cols * rows);
  const contrastFactor = (259 * (opts.contrast + 255)) / (255 * (259 - opts.contrast));
  const invGamma = 1 / Math.max(0.1, opts.gamma || 1);

  for (let i = 0; i < cols * rows; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const a = data[i * 4 + 3] / 255;
    // Composite over white
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) * a + 255 * (1 - a);
    let v = lum + opts.brightness;
    v = contrastFactor * (v - 128) + 128;
    v = Math.max(0, Math.min(255, v));
    v = Math.pow(v / 255, invGamma) * 255;
    if (opts.invert) v = 255 - v;
    buf[i] = v;
  }

  const out = new Uint8Array(cols * rows);
  if (opts.dither === 'grayscale') {
    for (let i = 0; i < buf.length; i++) {
      out[i] = Math.round(255 - Math.max(0, Math.min(255, buf[i])));
    }
    return out;
  }

  if (opts.dither === 'threshold') {
    const th = opts.threshold;
    for (let i = 0; i < buf.length; i++) {
      out[i] = buf[i] < th ? 255 : 0;
    }
    return out;
  }

  if (opts.dither === 'halftone') {
    // 4x4 Bayer ordered halftone matrix (crisp retro/newsprint engraving look)
    const bayer = [
      [0, 8, 2, 10],
      [12, 4, 14, 6],
      [3, 11, 1, 9],
      [15, 7, 13, 5],
    ];
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        const threshold = ((bayer[y & 3][x & 3] + 0.5) / 16) * 255;
        out[idx] = buf[idx] < threshold ? 255 : 0;
      }
    }
    return out;
  }

  // Error diffusion kernels (LightBurn standard algorithms)
  const kernels: Record<string, { div: number; taps: [number, number, number][] }> = {
    floyd: {
      div: 16,
      taps: [
        [1, 0, 7],
        [-1, 1, 3],
        [0, 1, 5],
        [1, 1, 1],
      ],
    },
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
    atkinson: {
      div: 8,
      taps: [
        [1, 0, 1], [2, 0, 1],
        [-1, 1, 1], [0, 1, 1], [1, 1, 1],
        [0, 2, 1],
      ],
    },
  };

  const kernel = kernels[opts.dither] || kernels.jarvis;
  for (let y = 0; y < rows; y++) {
    const rtl = y % 2 === 1;
    for (let xi = 0; xi < cols; xi++) {
      const x = rtl ? cols - 1 - xi : xi;
      const idx = y * cols + x;
      const oldVal = buf[idx];
      const newVal = oldVal < 128 ? 0 : 255;
      out[idx] = newVal === 0 ? 255 : 0; // darkness
      const err = (oldVal - newVal) / kernel.div;
      for (const [dx, dy, w] of kernel.taps) {
        const nx = x + (rtl ? -dx : dx);
        const ny = y + dy;
        if (nx >= 0 && nx < cols && ny >= 0 && ny < rows) {
          buf[ny * cols + nx] += err * w;
        }
      }
    }
  }
  return out;
}

// Render dithered preview onto an offscreen canvas for CadCanvas
const ditherPreviewCache = new Map<string, HTMLCanvasElement>();

export function getDitheredPreviewCanvas(shape: ImageShape, onReady?: () => void): HTMLCanvasElement | null {
  const key = `${shape.id}|${shape.dither}|${shape.contrast}|${shape.brightness}|${shape.gamma}|${shape.invert}|${shape.threshold}`;
  const cached = ditherPreviewCache.get(key);
  if (cached) return cached;

  const img = getLoadedImage(shape.dataUrl, onReady);
  if (!img) return null;

  const maxDim = 260;
  const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const cols = aspect >= 1 ? maxDim : Math.max(20, Math.round(maxDim * aspect));
  const rows = aspect >= 1 ? Math.max(20, Math.round(maxDim / aspect)) : maxDim;

  const grid = ditherToGrayscaleGrid(img, cols, rows, shape);
  const c = document.createElement('canvas');
  c.width = cols;
  c.height = rows;
  const ctx = c.getContext('2d')!;
  const imgData = ctx.createImageData(cols, rows);
  for (let i = 0; i < grid.length; i++) {
    const dark = grid[i];
    // Render dark pixels as bright warm laser-preview ink on dark bed, or crisp white-on-transparent
    imgData.data[i * 4] = 248;
    imgData.data[i * 4 + 1] = 250;
    imgData.data[i * 4 + 2] = 252;
    imgData.data[i * 4 + 3] = dark;
  }
  ctx.putImageData(imgData, 0, 0);

  if (ditherPreviewCache.size > 24) ditherPreviewCache.clear();
  ditherPreviewCache.set(key, c);
  return c;
}

// Douglas-Peucker simplification
function simplifyPoints(pts: Point[], eps: number): Point[] {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let idx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const dist =
      lenSq === 0
        ? Math.hypot(p.x - a.x, p.y - a.y)
        : Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.sqrt(lenSq);
    if (dist > maxDist) {
      maxDist = dist;
      idx = i;
    }
  }
  if (maxDist > eps) {
    const left = simplifyPoints(pts.slice(0, idx + 1), eps);
    const right = simplifyPoints(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

// Marching Squares Image Trace -> vector contours in mm
export function traceImageToContours(
  img: HTMLImageElement,
  originX: number,
  originY: number,
  widthMm: number,
  heightMm: number,
  threshold: number,
  invert: boolean,
  smoothness: number
): Point[][] {
  const maxRes = 220;
  const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const w = aspect >= 1 ? maxRes : Math.max(24, Math.round(maxRes * aspect));
  const h = aspect >= 1 ? Math.max(24, Math.round(maxRes / aspect)) : maxRes;

  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const ctx = off.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const lum = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    const inside = invert ? lum > threshold : lum < threshold;
    mask[i] = inside ? 1 : 0;
  }

  // Collect boundary segments via Marching Squares
  type Seg = [Point, Point];
  const segs: Seg[] = [];
  const at = (x: number, y: number) => (x >= 0 && x < w && y >= 0 && y < h ? mask[y * w + x] : 0);

  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const code =
        (at(x, y) << 3) |
        (at(x + 1, y) << 2) |
        (at(x + 1, y + 1) << 1) |
        at(x, y + 1);
      if (code === 0 || code === 15) continue;
      const top: Point = { x: x + 0.5, y };
      const right: Point = { x: x + 1, y: y + 0.5 };
      const bottom: Point = { x: x + 0.5, y: y + 1 };
      const left: Point = { x, y: y + 0.5 };

      const push = (a: Point, b: Point) => segs.push([a, b]);
      switch (code) {
        case 1: case 14: push(left, bottom); break;
        case 2: case 13: push(bottom, right); break;
        case 3: case 12: push(left, right); break;
        case 4: case 11: push(top, right); break;
        case 5: push(left, top); push(bottom, right); break;
        case 6: case 9: push(top, bottom); break;
        case 7: case 8: push(left, top); break;
        case 10: push(top, right); push(left, bottom); break;
      }
    }
  }

  // Stitch segments into polylines
  const keyOf = (p: Point) => `${Math.round(p.x * 2)},${Math.round(p.y * 2)}`;
  const adj = new Map<string, number[]>();
  segs.forEach((s, idx) => {
    for (const p of s) {
      const k = keyOf(p);
      const list = adj.get(k);
      if (list) list.push(idx);
      else adj.set(k, [idx]);
    }
  });

  const used = new Uint8Array(segs.length);
  const contours: Point[][] = [];

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Point[] = [segs[i][0], segs[i][1]];
    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      const candidates = adj.get(keyOf(tail)) || [];
      for (const cIdx of candidates) {
        if (used[cIdx]) continue;
        used[cIdx] = 1;
        const [p0, p1] = segs[cIdx];
        if (keyOf(p0) === keyOf(tail)) chain.push(p1);
        else chain.push(p0);
        extended = true;
        break;
      }
    }
    if (chain.length >= 6) {
      const mmPts = chain.map((p) => ({
        x: originX + (p.x / (w - 1)) * widthMm,
        y: originY + (p.y / (h - 1)) * heightMm,
      }));
      const simplified = simplifyPoints(mmPts, Math.max(0.1, smoothness));
      if (simplified.length >= 3) contours.push(simplified);
    }
  }

  return contours;
}

// Image Masking: clips an ImageShape to the exact closed contour of a vector mask shape
export async function maskImageWithPolylines(
  image: ImageShape,
  maskPolys: { points: Point[]; closed: boolean }[]
): Promise<string> {
  const img = await loadImageAsync(image.dataUrl);
  const w = Math.min(1200, Math.max(200, img.naturalWidth));
  const h = Math.min(1200, Math.max(200, img.naturalHeight));
  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const ctx = off.getContext('2d')!;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.beginPath();
  for (const poly of maskPolys) {
    if (poly.points.length < 3) continue;
    poly.points.forEach((p, idx) => {
      const px = ((p.x - image.x) / Math.max(0.01, image.width)) * w;
      const py = ((p.y - image.y) / Math.max(0.01, image.height)) * h;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
  }
  ctx.clip();
  ctx.drawImage(img, 0, 0, w, h);
  ctx.restore();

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
