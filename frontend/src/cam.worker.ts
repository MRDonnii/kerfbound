/// <reference lib="webworker" />
// Regner laserjobbet i en baggrundstråd, så skærmen ikke fryser ved store billeder.
import { TextOutlineResponse } from './api';
import { generateExportGcode, generateLaserGcode, LaserCamOptions } from './geometry/laserCam';
import { PixelBuffer } from './imaging';
import { primeTextOutline } from './textOutline';
import { CadShape, LayerConfig, TextShape } from './types';

export interface CamRequest {
  shapes: CadShape[];
  layers: Record<number, LayerConfig>;
  options: LaserCamOptions;
  images: Record<string, PixelBuffer>;
  outlines: [TextShape, TextOutlineResponse][];
  forExport: boolean;
}

export function runCam({ shapes, layers, options, images, outlines, forExport }: CamRequest) {
  for (const [shape, outline] of outlines) primeTextOutline(shape, outline);
  return (forExport ? generateExportGcode : generateLaserGcode)(shapes, layers, options, images);
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = (event: MessageEvent<CamRequest>) => {
    const result = runCam(event.data);
    const { xy, power, speed, op } = result.segments;
    self.postMessage(result, { transfer: [xy.buffer, power.buffer, speed.buffer, op.buffer] });
  };
}
