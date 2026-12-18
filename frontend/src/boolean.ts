import { CadShape, PathShape, Point } from './types';
import { getSelectionBounds, shapeToPolylines, uid } from './geometry';

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'xor';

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

function drawShapeMask(
  ctx: CanvasRenderingContext2D,
  shape: CadShape,
  minX: number,
  minY: number,
  scale: number,
  pad: number
) {
  const polys = shapeToPolylines(shape);
  ctx.beginPath();
  for (const poly of polys) {
    if (poly.points.length < 3) continue;
    poly.points.forEach((p, i) => {
      const x = pad + (p.x - minX) * scale;
      const y = pad + (p.y - minY) * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
  }
  ctx.fill();
}

// True 2D Boolean (Union / Subtract / Intersect / XOR) via high-res alpha compositing + Marching Squares
export function performBoolean(
  shapes: CadShape[],
  op: BooleanOp,
  layerId: number
): PathShape[] {
  if (shapes.length < 2) return [];
  const bounds = getSelectionBounds(shapes);
  if (!bounds || bounds.width < 0.1 || bounds.height < 0.1) return [];

  const maxRes = 420;
  const pad = 4;
  const scale = Math.min((maxRes - pad * 2) / bounds.width, (maxRes - pad * 2) / bounds.height);
  const w = Math.max(16, Math.ceil(bounds.width * scale) + pad * 2);
  const h = Math.max(16, Math.ceil(bounds.height * scale) + pad * 2);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';

  // Draw base shape(s)
  drawShapeMask(ctx, shapes[0], bounds.minX, bounds.minY, scale, pad);

  const compMap: Record<BooleanOp, GlobalCompositeOperation> = {
    union: 'source-over',
    subtract: 'destination-out',
    intersect: 'source-in',
    xor: 'xor',
  };

  for (let i = 1; i < shapes.length; i++) {
    ctx.globalCompositeOperation = compMap[op];
    drawShapeMask(ctx, shapes[i], bounds.minX, bounds.minY, scale, pad);
  }
  ctx.globalCompositeOperation = 'source-over';

  const img = ctx.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    mask[i] = img[i * 4 + 3] > 127 ? 1 : 0;
  }

  // Marching squares contour extraction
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
  const labelMap: Record<BooleanOp, string> = {
    union: 'Svejset',
    subtract: 'Udklippet',
    intersect: 'Fællesmængde',
    xor: 'XOR',
  };
  const groupId = uid();
  const results: PathShape[] = [];

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Point[] = [segs[i][0], segs[i][1]];
    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      const cands = adj.get(keyOf(tail)) || [];
      for (const cIdx of cands) {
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
        x: bounds.minX + (p.x - pad) / scale,
        y: bounds.minY + (p.y - pad) / scale,
      }));
      const simplified = simplifyPoints(mmPts, Math.max(0.15, 0.7 / scale));
      if (simplified.length >= 3) {
        results.push({
          id: uid(),
          name: `${labelMap[op]} ${results.length + 1}`,
          kind: 'path',
          layerId,
          groupId: results.length > 0 ? groupId : undefined,
          rotation: 0,
          points: simplified,
          closed: true,
        });
      }
    }
  }
  if (results.length > 1) {
    results[0].groupId = groupId;
  }
  return results;
}
