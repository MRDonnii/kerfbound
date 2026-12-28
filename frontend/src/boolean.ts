import { CadShape, PathShape } from './types';
import { clip } from './geometry/clip';
import { regionOf } from './geometry/offset';
import { groupUnits, uid } from './geometry/shapes';

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'xor';

const LABELS: Record<BooleanOp, string> = {
  union: 'Svejset',
  subtract: 'Udklippet',
  intersect: 'Fællesmængde',
  xor: 'Uden overlap',
};

export interface BooleanResult {
  paths: PathShape[];
  /** Figurerne, resultatet erstatter. Resten (streger, billeder, andre lag) bliver stående. */
  used: CadShape[];
}

/**
 * Hver figur eller gruppe er én operand med sine huller; ved udklip trækkes de
 * øvrige fra den nederste. Resultatet får den nederstes lag. null = under to
 * lukkede figurer.
 */
export function booleanShapes(shapes: CadShape[], op: BooleanOp): BooleanResult | null {
  const regions = groupUnits(shapes)
    .map((unit) => regionOf(unit))
    .filter((r) => r.rings.length);
  if (regions.length < 2) return null;

  const operands = regions.map((r) => r.rings);
  const rings =
    op === 'union'
      ? clip([operands.flat()], (w) => w[0] > 0)
      : op === 'subtract'
        ? clip([operands[0], operands.slice(1).flat()], (w) => w[0] > 0 && w[1] <= 0)
        : op === 'intersect'
          ? clip(operands, (w) => w.every((v) => v > 0))
          : clip(operands, (w) => w.filter((v) => v > 0).length % 2 === 1);

  const groupId = rings.length > 1 ? uid() : undefined;
  return {
    used: regions.flatMap((r) => r.used.filter((s) => s.kind === 'text' || hasArea(s))),
    paths: rings.map((points, i) => ({
      id: uid(),
      name: rings.length > 1 ? `${LABELS[op]} ${i + 1}` : LABELS[op],
      kind: 'path',
      layerId: regions[0].layerId,
      rotation: 0,
      ...(groupId && { groupId }),
      points,
      closed: true,
    })),
  };
}

/** Åbne streger indgår ikke i fladen og må derfor ikke slettes. */
const hasArea = (s: CadShape) => s.kind !== 'line' && !(s.kind === 'path' && !s.closed);
