// Asynkron forhåndsvisning af dithering/kontrast/lys/gamma/invert, så lærredet holder 60 fps.
import { ditherImage, getLoadedImage, placeImage } from '../imaging';
import type { ImageShape } from '../types';

const MAX_CACHE = 32;
const MAX_DIM = 320;

const previewCache = new Map<string, HTMLCanvasElement>();
const imageIds = new Map<string, number>();
const pending = new Set<string>();
const queue: { key: string; job: () => void }[] = [];
let scheduled = false;

function parseRgb(color: string): [number, number, number] {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color.trim());
  if (hex) return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)];
  const rgb = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color);
  if (rgb) return [Math.round(Number(rgb[1])), Math.round(Number(rgb[2])), Math.round(Number(rgb[3]))];
  return [237, 240, 236];
}

function keyOf(shape: ImageShape, ink: string): string {
  let id = imageIds.get(shape.dataUrl);
  if (id === undefined) {
    id = imageIds.size;
    imageIds.set(shape.dataUrl, id);
  }
  const aspect = (shape.width / Math.max(0.01, shape.height)).toFixed(3);
  return [
    id,
    aspect,
    shape.dither,
    shape.contrast,
    shape.brightness,
    shape.gamma,
    shape.invert ? 1 : 0,
    shape.threshold,
    shape.flipX ? 1 : 0,
    shape.flipY ? 1 : 0,
    ink,
  ].join('|');
}

function pump() {
  scheduled = false;
  const next = queue.shift();
  if (!next) return;
  pending.delete(next.key);
  next.job();
  if (queue.length > 0) {
    scheduled = true;
    window.setTimeout(pump, 0);
  }
}

function enqueue(key: string, job: () => void) {
  if (pending.has(key)) return;
  pending.add(key);
  queue.push({ key, job });
  if (!scheduled) {
    scheduled = true;
    window.setTimeout(pump, 0);
  }
}

function setCached(key: string, canvas: HTMLCanvasElement) {
  if (previewCache.has(key)) previewCache.delete(key);
  else if (previewCache.size >= MAX_CACHE) {
    const oldest = previewCache.keys().next().value;
    if (oldest !== undefined) previewCache.delete(oldest);
  }
  previewCache.set(key, canvas);
}

/**
 * Returnerer den ditherede forhåndsvisning, hvis den er klar i cachen.
 * Ellers sættes beregningen i kø i baggrunden og `onReady` kaldes, når den er færdig.
 */
export function getImagePreview(
  shape: ImageShape,
  inkColor: string,
  onReady: () => void
): { preview: HTMLCanvasElement | null; raw: HTMLImageElement | null } {
  const key = keyOf(shape, inkColor);
  const cached = previewCache.get(key);
  const raw = getLoadedImage(shape.dataUrl, onReady);
  if (cached) {
    // LRU-opdatering
    previewCache.delete(key);
    previewCache.set(key, cached);
    return { preview: cached, raw };
  }
  if (!raw) return { preview: null, raw: null };

  const snapshot: ImageShape = { ...shape, rotation: 0 };
  const [r, g, b] = parseRgb(inkColor);
  enqueue(key, () => {
    try {
      const aspect = snapshot.width / Math.max(0.01, snapshot.height);
      const cols = aspect >= 1 ? MAX_DIM : Math.max(20, Math.round(MAX_DIM * aspect));
      const rows = aspect >= 1 ? Math.max(20, Math.round(MAX_DIM / aspect)) : MAX_DIM;
      const source = document.createElement('canvas');
      source.width = cols;
      source.height = rows;
      const sctx = source.getContext('2d', { willReadFrequently: true });
      if (!sctx) return;
      sctx.drawImage(raw, 0, 0, cols, rows);
      const pixels = { width: cols, height: rows, data: sctx.getImageData(0, 0, cols, rows).data };

      const out = document.createElement('canvas');
      out.width = cols;
      out.height = rows;
      const octx = out.getContext('2d');
      if (!octx) return;
      const imgData = octx.createImageData(cols, rows);
      const placement = placeImage(snapshot, snapshot.width / cols, snapshot.height / rows);
      ditherImage(snapshot, pixels, placement, (y, dark) => {
        for (let x = 0; x < dark.length && x < cols; x++) {
          const i = (y * cols + x) * 4;
          imgData.data[i] = r;
          imgData.data[i + 1] = g;
          imgData.data[i + 2] = b;
          imgData.data[i + 3] = dark[x];
        }
      });
      octx.putImageData(imgData, 0, 0);
      setCached(key, out);
      onReady();
    } catch {
      // Ignorér ødelagt billede i preview-køen; råbillede vises stadig hvis muligt.
    }
  });

  return { preview: null, raw };
}
