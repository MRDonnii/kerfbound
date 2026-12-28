// Skabelonerne til et nyt projekt. Pyntestreger ligger på et stregmarkerings-lag,
// så laseren ikke fylder fladen inden for dem.
import { CadShape } from './types';
import { uid } from './geometry/shapes';
import { fitText, GenLayers, GenResult, measureText, TextMeasure } from './generators';

export interface TemplateDef {
  id: 'empty' | 'keychain' | 'coaster' | 'nameplate' | 'doorsign';
  name: string;
  desc: string;
  /**
   * Kald igen med serverens tekstmål (`measure`), når omridsene er hentet, så
   * teksten står præcis midt i feltet.
   */
  build: (layers: GenLayers, measure?: TextMeasure) => GenResult;
}

const rect = (name: string, layerId: number, width: number, height: number, cornerRadius: number, inset = 0): CadShape => ({
  id: uid(), name, kind: 'rect', layerId, rotation: 0, x: 40 + inset, y: 40 + inset, width: width - inset * 2, height: height - inset * 2, cornerRadius,
});

const circle = (name: string, layerId: number, cx: number, cy: number, r: number): CadShape => ({
  id: uid(), name, kind: 'ellipse', layerId, rotation: 0, cx, cy, rx: r, ry: r,
});

const text = (
  name: string,
  content: string,
  layerId: number,
  cx: number,
  cy: number,
  fontSize: number,
  maxWidth: number,
  measure: TextMeasure
): CadShape =>
  fitText(
    { id: uid(), name, kind: 'text', layerId, rotation: 0, x: 0, y: 0, text: content, fontSize, fontFamily: 'sans-serif', letterSpacing: 0 },
    { x: cx, y: cy },
    maxWidth,
    measure
  );

/** Resultat med pyntestreg: laget skal være en streg, ellers brændes fladen. */
const marked = (layers: GenLayers, shapes: (mark: number) => CadShape[]): GenResult => {
  const mark = layers.mark ?? 2;
  return { shapes: shapes(mark), layerPatches: mark === layers.cut ? {} : { [mark]: { mode: 'line' } } };
};

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'empty',
    name: 'Tom arbejdsflade',
    desc: 'Start helt fra bunden uden objekter.',
    build: () => ({ shapes: [] }),
  },
  {
    id: 'keychain',
    name: 'Nøglering (60 × 24 mm)',
    desc: 'Afrundet ramme med 5 mm ophængshul og graveret navn.',
    build: (layers, measure = measureText) => ({
      shapes: [
        rect('Nøglering · Ramme', layers.cut, 60, 24, 12),
        circle('Nøglering · Hul', layers.cut, 48, 52, 2.5),
        text('Nøglering · Tekst', 'NAVN', layers.engrave, 75, 52, 11, 42, measure),
      ],
    }),
  },
  {
    id: 'coaster',
    name: 'Bordskåner (Ø100 mm)',
    desc: 'Rund skabelon med indre pyntecirkel og tekst.',
    build: (layers, measure = measureText) =>
      marked(layers, (mark) => [
        circle('Bordskåner · Yderkant', layers.cut, 90, 90, 50),
        circle('Bordskåner · Ring', mark, 90, 90, 43),
        text('Bordskåner · Tekst', 'HJEMME', layers.engrave, 90, 90, 13, 70, measure),
      ]),
  },
  {
    id: 'nameplate',
    name: 'Navneskilt (100 × 35 mm)',
    desc: 'Klassisk skilt med to skruehuller og centreret tekst.',
    build: (layers, measure = measureText) => ({
      shapes: [
        rect('Skilt · Ramme', layers.cut, 100, 35, 4),
        circle('Skruehul V', layers.cut, 48, 57.5, 2),
        circle('Skruehul H', layers.cut, 132, 57.5, 2),
        text('Skilt · Tekst', 'VÆRKSTED', layers.engrave, 90, 57.5, 14, 74, measure),
      ],
    }),
  },
  {
    id: 'doorsign',
    name: 'Dørskilt (200 × 80 mm)',
    desc: 'Stort skilt med dobbeltramme og tydelig overskrift.',
    build: (layers, measure = measureText) =>
      marked(layers, (mark) => [
        rect('Dørskilt · Yderkant', layers.cut, 200, 80, 8),
        rect('Dørskilt · Inderramme', mark, 200, 80, 5, 6),
        text('Dørskilt · Tekst', 'VELKOMMEN', layers.engrave, 140, 80, 22, 172, measure),
      ]),
  },
];
