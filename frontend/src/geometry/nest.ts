import { Bounds, CadShape } from '../types';
import { getSelectionBounds, groupUnits, moveShape, rotatePoint, getRawCenter } from './shapes';

const MARGIN = 5;

const touches = (a: Bounds, b: Bounds, gap = 0) =>
  a.minX < b.maxX + gap && b.minX < a.maxX + gap && a.minY < b.maxY + gap && b.minY < a.maxY + gap;

interface Cluster {
  items: CadShape[];
  box: Bounds;
}

/** Figurer, der ligger inden i eller overlapper hinanden, hører sammen (fx et O og dets hul). */
function cluster(units: CadShape[][]): Cluster[] {
  const out: Cluster[] = units.map((items) => ({ items, box: getSelectionBounds(items)! }));
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (!touches(out[i].box, out[j].box)) continue;
      const items = [...out[i].items, ...out[j].items];
      out[i] = { items, box: getSelectionBounds(items)! };
      out.splice(j, 1);
      j = i;
    }
  }
  return out;
}

function quarterTurn(c: Cluster): Cluster {
  const pivot = { x: (c.box.minX + c.box.maxX) / 2, y: (c.box.minY + c.box.maxY) / 2 };
  const items = c.items.map((s) => {
    const from = getRawCenter(s);
    const to = rotatePoint(from, pivot, 90);
    return { ...moveShape(s, to.x - from.x, to.y - from.y), rotation: (s.rotation + 90) % 360 };
  });
  return { items, box: getSelectionBounds(items)! };
}

export interface NestResult {
  shapes: CadShape[];
  moved: number;
  /** Navne på emner, der er bredere end rullen, begge veje. De er ikke flyttet. */
  tooWide: string[];
}

/**
 * Pakker emnerne i rækker inden for bredden. Låste og billeder bliver liggende og
 * spærrer deres plads; skjulte figurer røres ikke.
 */
export function autoNestShapes(shapes: CadShape[], maxWidthMm: number, gapMm = 4): NestResult {
  const usable = maxWidthMm - MARGIN * 2;
  const fixed: Bounds[] = [];
  const tooWide: string[] = [];
  const items: Cluster[] = [];

  for (let c of cluster(groupUnits(shapes.filter((s) => !s.hidden)))) {
    if (c.items.some((s) => s.locked || s.kind === 'image')) {
      fixed.push(c.box);
      continue;
    }
    // Lav pakning: rejste emner lægges ned, og for brede drejes, hvis de så kan være der.
    const lieDown = c.box.height > c.box.width * 1.15 && c.box.height <= usable;
    if (lieDown || c.box.width > usable) {
      const turned = quarterTurn(c);
      if (turned.box.width <= usable) c = turned;
    }
    if (c.box.width > usable + 1e-6) {
      tooWide.push(c.items[0].name);
      fixed.push(c.box);
    } else items.push(c);
  }

  items.sort((a, b) => b.box.height - a.box.height);
  const placed = new Map<string, CadShape>();
  let x = MARGIN;
  let y = MARGIN;
  let rowHeight = 0;
  for (const { items: members, box } of items) {
    for (;;) {
      if (x > MARGIN && x + box.width > MARGIN + usable + 1e-6) {
        x = MARGIN;
        y += rowHeight + gapMm;
        rowHeight = 0;
      }
      const spot = { minX: x, minY: y, maxX: x + box.width, maxY: y + box.height, width: box.width, height: box.height };
      const block = fixed.find((f) => touches(spot, f, gapMm - 1e-6));
      if (!block) break;
      // Er rækken tom, og kan emnet ikke komme forbi spærringen, rykkes der ned under den.
      if (block.maxX + gapMm + box.width <= MARGIN + usable) x = block.maxX + gapMm;
      else if (x > MARGIN) x = MARGIN + usable;
      else y = block.maxY + gapMm;
    }
    for (const s of members) placed.set(s.id, moveShape(s, x - box.minX, y - box.minY));
    x += box.width + gapMm;
    rowHeight = Math.max(rowHeight, box.height);
  }

  return { shapes: shapes.map((s) => placed.get(s.id) ?? s), moved: placed.size, tooWide };
}
