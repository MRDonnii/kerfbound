// SVG- og DXF-eksport i rigtige mm. Det, der ikke skæres (skjult, hjælpelag, output fra), kommer ikke med.
import type { CadShape, LayerConfig } from '../types';
import { createDefaultLayers } from '../layers';
import { getSelectionBounds, shapeToPolylines } from './shapes';

type Layers = Record<number, LayerConfig>;

function exportable(shapes: CadShape[], layers: Layers): CadShape[] {
  return shapes.filter((s) => {
    const layer = layers[s.layerId];
    return !s.hidden && s.kind !== 'image' && layer && !layer.isTool && layer.output && layer.show;
  });
}

/** Sort/hvid-laget tegnes sort, så det kan ses på hvid baggrund i andre programmer. */
const exportColor = (layer: LayerConfig) => (layer.id === 0 ? '#000000' : layer.color);

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f = (n: number) => String(Math.round(n * 1000) / 1000);

/** viewBox'en har bordets koordinater, så en eksport, der hentes ind igen, ligger samme sted. */
export function exportShapesToSvg(
  shapes: CadShape[],
  mirrorX: boolean,
  weedingHorizontal = false,
  weedingVertical = false,
  layers: Layers = createDefaultLayers()
): string {
  const filtered = exportable(shapes, layers);
  const bounds = getSelectionBounds(filtered);
  if (!bounds) return '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm"></svg>';
  const w = Math.max(1, bounds.width);
  const h = Math.max(1, bounds.height);
  const flip = (x: number) => (mirrorX ? bounds.minX + bounds.maxX - x : x);
  const stroke = (color: string) => `fill="none" stroke="${color}" stroke-width="0.2"`;

  const groups = new Map<number, string[]>();
  for (const s of filtered) {
    const d = shapeToPolylines(s)
      .filter((p) => p.points.length > 1)
      .map((poly) => poly.points.map((p, i) => `${i ? 'L' : 'M'}${f(flip(p.x))} ${f(p.y)}`).join(' ') + (poly.closed ? ' Z' : ''))
      .join(' ');
    if (!d) continue;
    const list = groups.get(s.layerId) ?? [];
    list.push(`<path data-name="${escapeXml(s.name)}" d="${d}"/>`);
    groups.set(s.layerId, list);
  }
  const body = [...groups].map(([id, paths]) => {
    const layer = layers[id];
    return `<g id="${layer.code}" inkscape:groupmode="layer" inkscape:label="${escapeXml(`${layer.code} ${layer.name}`)}" data-layer="${id}" ${stroke(exportColor(layer))}>${paths.join('')}</g>`;
  });
  if (weedingHorizontal && h > 30) {
    const y = f(bounds.minY + h / 2);
    body.push(`<path d="M${f(bounds.minX)} ${y} L${f(bounds.minX + w)} ${y}" ${stroke('#000000')}/>`);
  }
  if (weedingVertical && w > 30) {
    const x = f(bounds.minX + w / 2);
    body.push(`<path d="M${x} ${f(bounds.minY)} L${x} ${f(bounds.minY + h)}" ${stroke('#000000')}/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" data-kerfbound="1" width="${f(w)}mm" height="${f(h)}mm" viewBox="${f(bounds.minX)} ${f(bounds.minY)} ${f(w)} ${f(h)}">${body.join('')}</svg>`;
}

/** Nærmeste AutoCAD-farvenummer blandt de almindelige. */
const ACI: Record<number, number> = { 0: 7, 1: 5, 2: 1, 3: 3, 4: 2, 5: 30, 6: 4, 7: 6 };

/** Lagnavne uden æøå og specialtegn, så alle CAD-programmer kan læse dem. */
function dxfLayerName(layer: LayerConfig): string {
  const name = layer.name.replace(/æ/gi, 'ae').replace(/ø/gi, 'oe').replace(/å/gi, 'aa').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return name && name !== `Lag_${layer.code}` ? `${layer.code}_${name}` : layer.code;
}

/**
 * ASCII-DXF i mm med y opad. Med bordhøjden får filen maskinens koordinater (0,0 forrest til venstre);
 * uden den spejles y blot.
 */
export function exportShapesToDxf(shapes: CadShape[], layers: Layers = createDefaultLayers(), bedHeight = 0): string {
  const filtered = exportable(shapes, layers);
  const used = [...new Set(filtered.map((s) => s.layerId))].sort((a, b) => a - b);
  const out: (string | number)[] = [
    999, bedHeight ? `KERFBOUND h=${f(bedHeight)}` : 'KERFBOUND',
    0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, 4, 9, '$MEASUREMENT', 70, 1, 0, 'ENDSEC',
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, used.length,
  ];
  for (const id of used) {
    const color = exportColor(layers[id]);
    out.push(0, 'LAYER', 2, dxfLayerName(layers[id]), 70, 0, 62, ACI[id] ?? 7, 6, 'CONTINUOUS');
    if (id !== 0) out.push(420, parseInt(color.slice(1, 7), 16));
  }
  out.push(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');

  const y = (v: number) => f(bedHeight - v);
  for (const s of filtered) {
    const layer = dxfLayerName(layers[s.layerId]);
    if (s.kind === 'ellipse' && Math.abs(s.rx - s.ry) < 1e-6) {
      out.push(0, 'CIRCLE', 8, layer, 10, f(s.cx), 20, y(s.cy), 40, f(s.rx));
      continue;
    }
    for (const poly of shapeToPolylines(s)) {
      if (poly.points.length < 2) continue;
      if (s.kind === 'line') {
        const [a, b] = poly.points;
        out.push(0, 'LINE', 8, layer, 10, f(a.x), 20, y(a.y), 11, f(b.x), 21, y(b.y));
        continue;
      }
      out.push(0, 'LWPOLYLINE', 8, layer, 90, poly.points.length, 70, poly.closed ? 1 : 0);
      for (const p of poly.points) out.push(10, f(p.x), 20, y(p.y));
    }
  }
  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\n') + '\n';
}
