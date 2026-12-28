import assert from 'node:assert/strict';
import test from 'node:test';
import { CadShape, PathShape, Point, TextShape } from '../src/types';
import * as G from '../src/generators';
import { TEMPLATES } from '../src/templates';
import { offsetRings } from '../src/geometry/offset';
import { getRawCenter, getSelectionBounds, getShapeBounds } from '../src/geometry/shapes';
import { box, circle, inside, near, rect, text } from './tegning-hjaelp';

const ctx = (existing: CadShape[] = [], bed = { width: 810, height: 460 }): G.GenContext => ({
  layers: { cut: 0, engrave: 1 },
  bed,
  existing,
});

const overlap = (a: CadShape, b: CadShape) => {
  const p = getShapeBounds(a);
  const q = getShapeBounds(b);
  return p.minX < q.maxX && q.minX < p.maxX && p.minY < q.maxY && q.minY < p.maxY;
};

const test_params: G.MaterialTestParams = {
  rows: 3, cols: 4, minSpeed: 1000, maxSpeed: 3000, minPower: 20, maxPower: 80, cellSize: 10, gap: 3,
  mode: 'fill', lineInterval: 0.1, cutBorder: true, borderSpeed: 300, borderPower: 90,
};

test('materialetesten får et lag pr. felt med rigtig hastighed og effekt, tal og ramme med luft', () => {
  const res = G.generateMaterialTest(test_params, ctx());
  const cells = res.shapes.filter((s) => s.name.startsWith('Testfelt'));
  assert.equal(new Set(cells.map((s) => s.layerId)).size, 12);
  const p = res.layerPatches![cells[11].layerId];
  assert.deepEqual([p.speed, p.power, p.mode, p.passes], [3000, 80, 'fill', 1]);
  const labels = res.shapes.filter((s): s is TextShape => s.kind === 'text');
  for (const value of ['1000', '2000', '3000', '20%', '40%', '60%', '80%']) {
    assert.ok(labels.some((l) => l.text === value && l.layerId === 1), value);
  }
  const border = res.shapes.find((s) => s.name === 'Materialetest ramme')!;
  assert.equal(res.layerPatches![border.layerId].airAssist, true);
  assert.ok(!cells.some((s) => s.layerId === 0 || s.layerId === 1 || s.layerId === border.layerId));
  assert.ok(getShapeBounds(border).minX >= 5);
  assert.throws(() => G.generateMaterialTest({ ...test_params, rows: 8, cols: 8 }, ctx()), /ledige lag/);
});

test('fokustesten er almindelige streger på et eget lag', () => {
  const res = G.generateFocusRamp({ lines: 7, lengthMm: 30, spacingMm: 5, speed: 1500, power: 35 }, ctx());
  assert.equal(res.shapes.length, 7);
  assert.ok(res.shapes.every((s) => s.kind === 'line'));
  assert.equal(res.layerPatches![res.shapes[0].layerId].power, 35);
  box(res.shapes, [6, 6, 30, 40]);
});

const boxParams: G.BoxMakerParams = { width: 100, depth: 80, height: 50, thickness: 3, fingerWidth: 10, kerf: 0, includeLid: true };

/** Sidens omrids flyttet til (0,0). */
function ringOf(shapes: CadShape[], name: string): Point[] {
  const s = shapes.find((x) => x.name === `Kasse · ${name}`) as PathShape;
  const b = getShapeBounds(s);
  return s.points.map((p) => ({ x: p.x - b.minX, y: p.y - b.minY }));
}

test('kassens sider passer sammen: hvert punkt på en fælles kant ejes af netop én side', () => {
  const { shapes } = G.generateFingerBox(boxParams, ctx());
  assert.equal(shapes.length, 6);
  for (const s of shapes) assert.equal(s.layerId, 0);
  const front = ringOf(shapes, 'Forside');
  const left = ringOf(shapes, 'Venstre');
  const bottom = ringOf(shapes, 'Bund');
  // Hjørneklodserne ejes af bund og låg og af ingen andre.
  for (const [x, y] of [[1.5, 1.5], [98.5, 1.5], [1.5, 78.5], [98.5, 78.5]]) {
    assert.ok(inside({ x, y }, bottom) && inside({ x, y }, ringOf(shapes, 'Låg')));
  }
  for (const y of [1.5, 48.5]) assert.ok(!inside({ x: 1.5, y }, front) && !inside({ x: 1.5, y }, left));
  for (let z = 3.25; z < 47; z += 0.5) {
    // Forside og venstre side mødes i søjlen x<3, y<3.
    const n = Number(inside({ x: 1.5, y: 50 - z }, front)) + Number(inside({ x: 1.5, y: 50 - z }, left));
    assert.equal(n, 1, `lodret kant z=${z}`);
  }
  for (let x = 0.25; x < 100; x += 0.5) {
    const n = Number(inside({ x, y: 1.5 }, bottom)) + Number(inside({ x, y: 50 - 1.5 }, front));
    assert.equal(n, 1, `bundkant x=${x}`);
  }
  for (const name of ['Bund', 'Forside', 'Venstre']) box([{ ...rect(0, 0, 1, 1), kind: 'path', points: ringOf(shapes, name), closed: true } as CadShape], [0, 0, name === 'Venstre' ? 80 : 100, name === 'Bund' ? 80 : 50]);
});

test('kerf gør tapper bredere og hak smallere, så de skårne mål passer', () => {
  const kerf = 0.2;
  const plain = ringOf(G.generateFingerBox(boxParams, ctx()).shapes, 'Bund');
  const wide = G.generateFingerBox({ ...boxParams, kerf }, ctx()).shapes;
  const bottom = ringOf(wide, 'Bund');
  box([{ ...rect(0, 0, 1, 1), kind: 'path', points: bottom, closed: true } as CadShape], [0, 0, 100.2, 80.2]);
  // Vandrette kanter på yderlinjen er tapperne.
  const tabs = (ring: Point[]) =>
    ring.flatMap((p, i) => {
      const q = ring[(i + 1) % ring.length];
      return Math.abs(p.y) < 1e-3 && Math.abs(q.y) < 1e-3 ? [Math.abs(q.x - p.x)] : [];
    });
  assert.ok(tabs(plain).length > 1);
  near(tabs(bottom)[1], tabs(plain)[1] + kerf, 0.002);
  // Strålen fjerner kerf/2 på hver side: så fås de nominelle mål igen.
  const cut = offsetRings([bottom], -kerf / 2, 'sharp')[0];
  const b = getShapeBounds({ ...rect(0, 0, 1, 1), kind: 'path', points: cut, closed: true } as CadShape);
  near(b.width, 100, 0.002);
  near(b.height, 80, 0.002);
});

test('åben kasse, for lille kasse og en kasse der ikke kan være der', () => {
  const open = G.generateFingerBox({ ...boxParams, includeLid: false }, ctx()).shapes;
  assert.equal(open.length, 5);
  for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) assert.ok(!overlap(open[i], open[j]));
  assert.throws(() => G.generateFingerBox({ ...boxParams, height: 6 }, ctx()), /for lille/);
  assert.throws(() => G.generateFingerBox({ ...boxParams, width: 600, depth: 400, height: 400 }, ctx()), /plads|kan ikke være/);
});

test('nyt indhold lægges på en ledig plads', () => {
  const old = rect(0, 0, 200, 200);
  const res = G.createQuickShape('keychain', ctx([old]));
  assert.ok(res.shapes.every((s) => !overlap(s, old)));
  assert.equal(res.shapes[0].groupId, res.shapes[1].groupId);
  assert.throws(() => G.createQuickShape('star', ctx([rect(0, 0, 810, 460)])), /ledig plads/);
});

test('buetekst har ingen objekter for mellemrum', () => {
  const res = G.generateCurvedText('JENS OG BO', 55, 12, 140, ctx());
  assert.equal(res.shapes.length, 8);
  assert.ok(res.shapes.every((s) => s.kind === 'text' && s.text.trim() && s.layerId === 1));
  near((res.shapes[0].rotation + 140 / 2) % 360, 0);
});

test('Code 39 afviser æøå, Code 128 har rigtige mønstre, kontrolciffer og stillezone', () => {
  assert.throws(() => G.generateBarcode('søren-1', 'code39', 20, 0.6, ctx()), /Ø/);
  assert.throws(() => G.generateBarcode('æøå', 'code128', 20, 0.6, ctx()), /æ ø å/);
  assert.equal(G.CODE128.length, 107);
  assert.equal(new Set(G.CODE128).size, 107);
  G.CODE128.forEach((p, i) => assert.equal([...p].reduce((a, c) => a + Number(c), 0), i === 106 ? 13 : 11, `mønster ${i}`));

  const narrow = 0.5;
  const res = G.generateBarcode('Wikipedia', 'code128', 20, narrow, ctx());
  const bars = res.shapes.flatMap((s) => (s.kind === 'rect' ? [s] : []));
  const modules: number[] = [];
  bars.forEach((b, i) => {
    modules.push(Math.round(b.width / narrow));
    if (bars[i + 1]) modules.push(Math.round((bars[i + 1].x - b.x - b.width) / narrow));
  });
  const values: number[] = [];
  for (let i = 0; i + 7 < modules.length; i += 6) values.push(G.CODE128.indexOf(modules.slice(i, i + 6).join('')));
  assert.equal(values[0], 104);
  assert.equal(String.fromCharCode(...values.slice(1, -1).map((v) => v + 32)), 'Wikipedia');
  assert.equal(values[values.length - 1], 88);
  near(getSelectionBounds(res.shapes)!.minX, 10, 2);
  assert.ok(bars[0].x >= 10 * narrow);
  assert.ok(res.shapes.some((s) => s.kind === 'text' && s.text === 'Wikipedia'));
});

test('Wi-Fi-QR escaper specialtegn, åbne net er nopass, og for lang tekst giver en fejl', () => {
  assert.equal(G.wifiPayload('Cafe;Bar', 'a:b,c\\d"e'), 'WIFI:T:WPA;S:Cafe\\;Bar;P:a\\:b\\,c\\\\d\\"e;;');
  assert.equal(G.wifiPayload('Gæst', ''), 'WIFI:T:nopass;S:Gæst;;');
  assert.throws(() => G.generateQrCode('x'.repeat(3000), 40, ctx()), /for lang/);
  const res = G.generateQrCode('https://kerfbound.local', 40, ctx());
  near(getSelectionBounds(res.shapes)!.width, 40);
  assert.ok(res.shapes.every((s) => s.layerId === 1));
});

test('navneskilte: originalen erstattes, hvert skilt har navnet, intet overlapper', () => {
  const template = [rect(40, 40, 60, 24), circle(48, 52, 2.5), text(70, 47, 'NAVN')];
  const ids = template.map((s) => s.id);
  const names = ['Anders', 'Christoffer Østergaard', 'Bo'];
  const res = G.generateNameplates(names, ids, 2, ctx(template));
  assert.deepEqual(res.removeIds, ids);
  assert.equal(res.shapes.length, 9);
  const groups = [...new Set(res.shapes.map((s) => s.groupId))];
  assert.equal(groups.length, 3);
  const plates = groups.map((g) => res.shapes.filter((s) => s.groupId === g));
  plates.forEach((plate, i) => {
    const label = plate.find((s) => s.kind === 'text') as TextShape;
    assert.equal(label.text, names[i]);
    const frame = getShapeBounds(plate.find((s) => s.kind === 'rect')!);
    const b = getShapeBounds(label);
    assert.ok(b.minX >= frame.minX && b.maxX <= frame.maxX, `${names[i]} stikker ud`);
    assert.ok(!overlap(label, plate.find((s) => s.kind === 'ellipse')!), `${names[i]} rammer hullet`);
  });
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      const a = getSelectionBounds(plates[i])!;
      const b = getSelectionBounds(plates[j])!;
      assert.ok(a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY);
    }
  }
  const bare = G.generateNameplates(['Ida'], [template[0].id], 1, ctx([template[0]]));
  assert.ok(bare.shapes.some((s) => s.kind === 'text' && s.text === 'Ida'));
  const plain = G.generateNameplates(['Christoffer', 'Ærø Østergaard'], [], 2, ctx());
  assert.ok(!overlap(plain.shapes[0], plain.shapes[1]));
});

test('gitter og cirkel giver hver kopi egen gruppe og drejer hele figuren', () => {
  const tag = [rect(100, 100, 60, 24, { groupId: 'g' }), circle(108, 112, 2.5, { groupId: 'g' })];
  const grid = G.generateGridArray(tag, [tag[0].id], 2, 2, 5, 5, ctx().bed);
  assert.equal(grid.shapes.length, 6);
  assert.equal(new Set([...grid.shapes.map((s) => s.groupId), 'g']).size, 4);
  const circ = G.generateCircularArray(tag, [tag[0].id], 4, 100, true, ctx().bed);
  assert.equal(circ.shapes.length, 6);
  for (let i = 0; i < 6; i += 2) {
    const a = getRawCenter(circ.shapes[i]);
    const b = getRawCenter(circ.shapes[i + 1]);
    near(Math.hypot(a.x - b.x, a.y - b.y), 22);
  }
});

test('skabeloner: tekst centreret, fri af huller, og pyntestreger fylder ikke', () => {
  const layers = { cut: 0, engrave: 1, mark: 2 };
  for (const t of TEMPLATES.filter((x) => x.id !== 'empty')) {
    const res = t.build(layers);
    const label = res.shapes.find((s): s is TextShape => s.kind === 'text')!;
    const frame = getShapeBounds(res.shapes[0]);
    const b = getShapeBounds(label);
    assert.ok(b.minX > frame.minX && b.maxX < frame.maxX, t.id);
    near((b.minY + b.maxY) / 2, (frame.minY + frame.maxY) / 2, 0.01, t.id);
    if (t.id !== 'keychain') near((b.minX + b.maxX) / 2, (frame.minX + frame.maxX) / 2, 0.01, t.id);
    for (const hole of res.shapes.filter((s) => s.name.includes('hul') || s.name.includes('Hul'))) assert.ok(!overlap(label, hole), t.id);
    for (const deco of res.shapes.filter((s) => s.name.includes('Ring') || s.name.includes('Inderramme'))) {
      assert.equal(deco.layerId, 2);
      assert.equal(res.layerPatches![2].mode, 'line');
    }
  }
});
