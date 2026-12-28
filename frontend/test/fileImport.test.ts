import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptFor, detectKind, importFiles } from '../src/fileImport';
import { exportShapesToDxf, exportShapesToSvg } from '../src/geometry/export';
import { getSelectionBounds, getShapeBounds } from '../src/geometry/shapes';
import { createDefaultLayers } from '../src/layers';
import { readProject, writeProject } from '../src/projectFile';
import { DEFAULT_LASER_OPTIONS, DEFAULT_VINYL_CONFIG } from '../src/layers';
import type { CadShape } from '../src/types';

const layers = createDefaultLayers();
const ctx = (existing: CadShape[] = []) => ({ layers, activeLayerId: 0, bedWidth: 810, bedHeight: 460, existing });
const file = (name: string, body: string | Uint8Array) => new File([body as BlobPart], name);
const near = (a: number, b: number, tol = 0.02) => assert.ok(Math.abs(a - b) <= tol, `${a} skulle være ${b}`);
const square = (w: number, h = w) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" stroke="#f00" fill="none"/></svg>`;

test('flere filer med æøå: midt på et tomt bord, side om side uden overlap', async () => {
  const r = await importFiles([file('blå ølæske.svg', square(100, 60)), file('to', square(50)), file('tre.svg', square(30))], ctx());
  assert.equal(r.errors.length, 0);
  assert.equal(r.shapes.length, 3);
  const all = getSelectionBounds(r.shapes)!;
  near((all.minX + all.maxX) / 2, 405);
  near((all.minY + all.maxY) / 2, 230);
  const [a, b] = r.shapes.map(getShapeBounds);
  assert.ok(b.minX >= a.maxX + 4.9);
  assert.match(r.messages[0], /»blå ølæske.svg«: 1 figur, 100 × 60 mm/);
});

test('ved siden af det, der er der; for stort emne beholder målet', async () => {
  const first = (await importFiles([file('a.svg', square(100))], ctx())).shapes;
  const second = (await importFiles([file('b.svg', square(100))], ctx(first))).shapes;
  const a = getSelectionBounds(first)!, b = getSelectionBounds(second)!;
  assert.ok(b.minX >= a.maxX + 4.9 || b.maxX <= a.minX - 4.9 || b.minY >= a.maxY + 4.9);
  assert.ok(b.minX >= 3 && b.maxX <= 807 && b.minY >= 3 && b.maxY <= 457);
  const big = await importFiles([file('stor.svg', square(1200, 900))], ctx());
  const g = getSelectionBounds(big.shapes)!;
  near(g.width, 1200);
  near(g.minX, 0);
  near(g.maxY, 460);
  assert.match(big.messages.join(' '), /større end bordet/);
});

test('forkerte, tomme og ukendte filer giver danske beskeder; de gode kommer med', async () => {
  const heic = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]);
  const r = await importFiles([
    file('tegning.pdf', '%PDF-1.4'), file('logo.ai', '%PDF-1.5'), file('tom.svg', ''), file('foto.heic', heic),
    file('halv.svg', '<svg xmlns="x"><rect'), file('x.kerfbound', '{"format":"kerfbound-v2"'), file('skrald.bin', new Uint8Array([0, 1, 2, 3])),
    file('dårlig.dxf', 'hej\nmed\ndig\n'), file('god.svg', square(10)),
  ], ctx());
  assert.equal(r.shapes.length, 1);
  assert.equal(r.errors.length, 8);
  assert.match(r.errors[0], /»tegning.pdf« er en PDF/);
  assert.match(r.errors[3], /HEIC.*JPG/);
  assert.match(r.errors[4], /afbrudt eller beskadiget/);
  assert.match(r.errors[5], /Åbn projekt/);
  assert.ok(r.errors.every((e) => !/undefined|Error|JSON/.test(e)), r.errors.join('\n'));
});

test('genkendelse på indholdet uden eller med forkert endelse', () => {
  const kind = (s: string, name = 'fil') => detectKind(name, new TextEncoder().encode(s));
  assert.equal(kind('<?xml version="1.0"?>\n<svg xmlns="a"/>'), 'svg');
  assert.equal(kind('<?xml version="1.0"?>\n<LightBurnProject AppVersion="1">'), 'lbrn');
  assert.equal(kind('<LightBurnLibrary>', 'a.xml'), 'clb');
  assert.equal(kind('  0\nSECTION\n  2\nHEADER\n'), 'dxf');
  assert.equal(kind('IN;PU0,0;PD400,0;'), 'hpgl');
  assert.equal(kind('; GRBL\nG21\nG90\nM5\n', 'job.txt'), 'gcode');
  assert.equal(kind('{"format":"kerfbound-v2"}'), 'project');
});

test('iPad får ingen begrænsning i filvælgeren', () => {
  assert.equal(acceptFor('.dxf', 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', 5), '');
  assert.equal(acceptFor('.dxf', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), '');
  assert.equal(acceptFor('.dxf', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), '.dxf');
});

const drawing: CadShape[] = [
  { id: 'a', name: 'Skilt', layerId: 0, rotation: 0, kind: 'rect', x: 400, y: 100, width: 80, height: 40, cornerRadius: 5 },
  { id: 'b', name: 'Hul "ø"', layerId: 2, rotation: 0, kind: 'ellipse', cx: 100, cy: 200, rx: 25, ry: 25 },
  { id: 'c', name: 'Streg', layerId: 1, rotation: 30, kind: 'line', x1: 200, y1: 300, x2: 240, y2: 300 },
  { id: 'd', name: 'Hjælp', layerId: 30, rotation: 0, kind: 'line', x1: 0, y1: 0, x2: 700, y2: 400 },
  { id: 'e', name: 'Skjult', layerId: 0, rotation: 0, hidden: true, kind: 'line', x1: 0, y1: 0, x2: 700, y2: 400 },
];

for (const [ext, write] of [
  ['svg', () => exportShapesToSvg(drawing, false)],
  ['dxf', () => exportShapesToDxf(drawing)],
  ['dxf', () => exportShapesToDxf(drawing, layers, 460)],
] as [string, () => string][]) {
  test(`rundtur ${ext}: mål, placering og lag bevares, hjælpelag og skjulte udelades`, async () => {
    const r = await importFiles([file(`ud.${ext}`, write())], ctx());
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.shapes.map((s) => s.layerId).sort(), [0, 1, 2]);
    for (const original of drawing.slice(0, 3)) {
      const want = getShapeBounds(original);
      const got = getShapeBounds(r.shapes.find((s) => s.layerId === original.layerId)!);
      for (const k of ['minX', 'minY', 'width', 'height'] as const) near(got[k], want[k], 0.06);
    }
    // En tur mere giver samme mål.
    const again = await importFiles([file(`ud.${ext}`, ext === 'svg' ? exportShapesToSvg(r.shapes, false) : exportShapesToDxf(r.shapes))], ctx());
    near(getSelectionBounds(again.shapes)!.width, getSelectionBounds(r.shapes)!.width, 0.01);
    near(getSelectionBounds(again.shapes)!.minY, getSelectionBounds(r.shapes)!.minY, 0.01);
  });
}

test('LightBurn-filens koordinater bevares, og lagændringer meldes', async () => {
  const lbrn = '<LightBurnProject><CutSetting type="Cut"><index Value="0"/><speed Value="10"/></CutSetting><Shape Type="Rect" CutIndex="0" W="20" H="10"><XForm>1 0 0 1 100 50</XForm></Shape></LightBurnProject>';
  const r = await importFiles([file('a.lbrn2', lbrn)], ctx(drawing));
  near(getSelectionBounds(r.shapes)!.minX, 90);
  near(getSelectionBounds(r.shapes)!.minY, 405);
  assert.equal(r.layerPatches[0].speed, 600);
  assert.match(r.messages.join(' '), /ændret indstillingerne på C00/);
});

test('projektfil: rundtur, afkortet, tom og manipuleret', () => {
  const text = writeProject({ name: 'Æske', mode: 'laser', shapes: drawing, layers, vinyl: DEFAULT_VINYL_CONFIG, laserOptions: DEFAULT_LASER_OPTIONS });
  const back = readProject(text);
  assert.deepEqual(back.project.shapes, drawing);
  assert.deepEqual(back.messages, []);
  assert.throws(() => readProject(text.slice(0, 200)), /afbrudt eller beskadiget/);
  assert.throws(() => readProject(''), /tom/);
  assert.throws(() => readProject('{"format":"noget"}'), /ikke et Kerfbound-projekt/);
  assert.throws(() => readProject('null'), /ikke et Kerfbound-projekt/);
  const bad = readProject(JSON.stringify({
    format: 'kerfbound-v2', name: 7, mode: 'x', vinyl: null, laserOptions: { bedWidth: 'stor', maxS: 500 },
    layers: { 0: { speed: -5, power: 900, color: 5, output: 'nej' }, 30: { output: true }, 99: {} },
    shapes: [
      { kind: 'rect', x: 1, y: 1, width: null, height: 2 }, { kind: 'path', points: [{ x: 1, y: 1 }, { x: 'a', y: 2 }] },
      { kind: 'hologram' }, null, 'x', { kind: 'path' },
      { kind: 'ellipse', cx: 1, cy: 2, rx: 3, ry: 4, layerId: 77 },
    ],
  }));
  assert.equal(bad.project.shapes.length, 1);
  assert.equal(bad.project.shapes[0].layerId, 0);
  assert.equal(bad.project.name, 'Uden navn');
  assert.equal(bad.project.mode, 'laser');
  assert.equal(bad.project.layers[0].speed, 1);
  assert.equal(bad.project.layers[0].power, 100);
  assert.equal(bad.project.layers[0].output, true);
  assert.equal(bad.project.layers[30].output, false);
  assert.equal(bad.project.laserOptions.bedWidth, DEFAULT_LASER_OPTIONS.bedWidth);
  assert.equal(bad.project.laserOptions.maxS, 500);
  assert.equal(bad.messages.length, 3);
});
