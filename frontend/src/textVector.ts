import { api } from './api';
import { uid } from './geometry';
import { CadShape, PathShape } from './types';

const textPathCache = new Map<
  string,
  { paths: [number, number][][]; width: number; height: number }
>();

/**
 * Resolves all visible text shapes into true vector PathShapes using the
 * backend TrueType/OpenType font engine while keeping TextShape editable on
 * the canvas. Falls back to the original shape if the backend call fails.
 */
export async function resolveVectorizedShapes(
  shapes: CadShape[],
  fontFamilies: string[]
): Promise<CadShape[]> {
  const result: CadShape[] = [];
  for (const shape of shapes) {
    if (shape.kind !== 'text') {
      result.push(shape);
      continue;
    }
    const text = shape.text;
    if (!text.trim()) {
      result.push(shape);
      continue;
    }
    const family = fontFamilies.includes(shape.fontFamily)
      ? shape.fontFamily
      : fontFamilies[0] || shape.fontFamily;
    const key = `${text}|${family}`;
    try {
      let cached = textPathCache.get(key);
      if (!cached) {
        const fetched = await api.textToPaths(text, family, false, false);
        if (fetched && Array.isArray(fetched.paths) && fetched.paths.length > 0) {
          cached = fetched;
          if (textPathCache.size > 200) {
            textPathCache.clear();
          }
          textPathCache.set(key, cached);
        }
      }
      if (!cached || cached.paths.length === 0) {
        result.push(shape);
        continue;
      }
      const scale = shape.fontSize / Math.max(1, cached.height);
      const gid = shape.groupId || uid();
      let pushed = 0;
      cached.paths.forEach((pts, idx) => {
        if (pts.length < 2) return;
        const pathShape: PathShape = {
          id: `${shape.id}-v${idx}`,
          name: `${shape.name} #${idx + 1}`,
          kind: 'path',
          layerId: shape.layerId,
          groupId: gid,
          rotation: shape.rotation,
          hidden: shape.hidden,
          locked: shape.locked,
          points: pts.map(([x, y]) => ({
            x: shape.x + x * scale,
            y: shape.y + y * scale,
          })),
          closed: true,
        };
        result.push(pathShape);
        pushed++;
      });
      if (pushed === 0) {
        result.push(shape);
      }
    } catch {
      result.push(shape);
    }
  }
  return result;
}
