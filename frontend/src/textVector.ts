import { shapeToPolylines, uid } from './geometry';
import { ensureTextOutlines } from './textOutline';
import { CadShape, PathShape } from './types';

/**
 * Laver tekst om til rigtige stier (til »Konvertér til vektor« og eksport). Drejning og
 * spejling er bagt ind i punkterne, og alle konturer fra en tekst får samme gruppe.
 */
export async function resolveVectorizedShapes(shapes: CadShape[]): Promise<CadShape[]> {
  const { failed } = await ensureTextOutlines(shapes);
  if (failed.length) {
    throw new Error(`Teksten »${failed[0].text}« kunne ikke laves til bogstaver. Vælg en anden skrift, og prøv igen.`);
  }
  return shapes.flatMap((shape): CadShape[] => {
    if (shape.kind !== 'text') return [shape];
    const groupId = shape.groupId || uid();
    return shapeToPolylines(shape).map(
      (poly, idx): PathShape => ({
        id: `${shape.id}-v${idx}`,
        name: `${shape.name} #${idx + 1}`,
        kind: 'path',
        layerId: shape.layerId,
        groupId,
        rotation: 0,
        hidden: shape.hidden,
        locked: shape.locked,
        points: poly.points,
        closed: poly.closed,
      })
    );
  });
}
