// Indgangen til et laserjob fra skærmen: henter tekstomrids og billedpunkter og regner i en Web Worker.
import type { CamRequest } from './cam.worker';
import { imageSteps, LaserCamOptions, LaserJobResult } from './geometry/laserCam';
import { loadImagePixels, PixelBuffer } from './imaging';
import { ensureTextOutlines, getTextOutline } from './textOutline';
import { CadShape, LayerConfig, TextShape } from './types';

export interface LaserJobInput {
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  options: LaserCamOptions;
  /** Fil til andre programmer i stedet for et job til Pi'en. */
  forExport?: boolean;
}

const aborted = () => new DOMException('Beregningen blev afbrudt.', 'AbortError');

export async function computeLaserJob(input: LaserJobInput, signal?: AbortSignal): Promise<LaserJobResult> {
  const { shapes, layers, options } = input;
  const selected = options.cutSelectedOnly ? new Set(options.selectedIds) : null;
  const used = shapes.filter(
    (s) => !s.hidden && layers[s.layerId]?.output && !layers[s.layerId].isTool && (!selected || selected.has(s.id))
  );
  await ensureTextOutlines(used);
  const images: Record<string, PixelBuffer> = {};
  for (const shape of used) {
    if (shape.kind !== 'image') continue;
    const step = imageSteps(shape, layers[shape.layerId]);
    // Et billede, der ikke kan åbnes, udelades her og meldes af jobbet.
    await loadImagePixels(shape.dataUrl, shape.width / step.x, shape.height / step.y)
      .then((pixels) => (images[shape.id] = pixels))
      .catch(() => {});
  }
  if (signal?.aborted) throw aborted();

  const outlines = used.flatMap((s): CamRequest['outlines'] => {
    const outline = s.kind === 'text' ? getTextOutline(s) : null;
    return outline ? [[s as TextShape, outline]] : [];
  });
  const request: CamRequest = { shapes, layers, options, images, outlines, forExport: Boolean(input.forExport) };

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./cam.worker.ts', import.meta.url), { type: 'module' });
    const finish = () => {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      finish();
      reject(aborted());
    };
    signal?.addEventListener('abort', abort);
    worker.onmessage = (event: MessageEvent<LaserJobResult>) => {
      finish();
      resolve(event.data);
    };
    worker.onerror = () => {
      finish();
      reject(new Error('Jobbet kunne ikke beregnes. Gør billederne mindre, og prøv igen.'));
    };
    worker.postMessage(request, Object.values(images).map((i) => i.data.buffer));
  });
}
