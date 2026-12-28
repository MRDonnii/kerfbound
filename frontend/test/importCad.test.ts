import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDxf } from '../src/dxf';
import { parseClb, parseGcode, parseHpgl, parseLightBurn } from '../src/importers';
import { getShapeBounds, getSelectionBounds, shapeToPolylines } from '../src/geometry/shapes';
import { createDefaultLayers } from '../src/layers';
import type { CadShape } from '../src/types';

const ctx = { layers: createDefaultLayers(), activeLayerId: 5, bedWidth: 810, bedHeight: 460 };
const near = (a: number, b: number, tol = 0.03) => assert.ok(Math.abs(a - b) <= tol, `${a} skulle være ${b}`);
const box = (s: CadShape | CadShape[], want: number[], tol = 0.03) => {
  const b = Array.isArray(s) ? getSelectionBounds(s)! : getShapeBounds(s);
  [b.minX, b.minY, b.width, b.height].forEach((v, i) => near(v, want[i], tol));
};

const dxfText = (...codes: (string | number)[]) => codes.join('\n') + '\n';
const header = (units: number) => [0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, units, 0, 'ENDSEC'];
const entities = (...codes: (string | number)[]) => [0, 'SECTION', 2, 'ENTITIES', ...codes, 0, 'ENDSEC', 0, 'EOF'];

test('DXF: tommer og bulge', () => {
  // To punkter 2 tommer fra hinanden med bulge 1 = halvcirkel med radius 25,4 mm.
  const r = parseDxf(dxfText(...header(1), ...entities(0, 'LWPOLYLINE', 8, '0', 90, 2, 70, 0, 10, 1, 20, 1, 42, 1, 10, 3, 20, 1)), ctx);
  box(r.shapes[0], [25.4, 460 - 25.4, 50.8, 25.4]);
});

test('DXF: cirkel, bue, ellipse, spline og lagfarver', () => {
  const r = parseDxf(dxfText(
    ...header(4),
    0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 0, 'LAYER', 2, 'Skæring', 62, 1, 0, 'LAYER', 2, 'Skjult', 62, -3, 0, 'ENDTAB', 0, 'ENDSEC',
    ...entities(
      0, 'CIRCLE', 8, 'Skæring', 10, 100, 20, 100, 40, 20,
      0, 'ARC', 8, 'C03', 10, 200, 20, 100, 40, 10, 50, 0, 51, 90,
      0, 'ELLIPSE', 8, '0', 10, 300, 20, 100, 11, 30, 21, 0, 40, 0.5, 41, 0, 42, 6.283185307179586,
      // Kvadratisk spline (0,0)-(50,100)-(100,0): toppen er i y=50.
      0, 'SPLINE', 8, '0', 70, 8, 71, 2, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 10, 400, 20, 0, 10, 450, 20, 100, 10, 500, 20, 0,
      0, 'LINE', 8, 'Skjult', 10, 0, 20, 0, 11, 5, 21, 5,
      0, 'MTEXT', 8, '0', 10, 0, 20, 0, 1, 'Hej',
    ),
  ), ctx);
  assert.equal(r.shapes.length, 4);
  const [circle, arc, ellipse, spline] = r.shapes;
  box(circle, [80, 340, 40, 40]);
  assert.equal(circle.layerId, 2);
  box(arc, [200, 350, 10, 10]);
  assert.equal(arc.layerId, 3);
  box(ellipse, [270, 345, 60, 30], 0.1);
  box(spline, [400, 410, 100, 50]);
  assert.match(r.messages.join(' '), /1 × tekst/);
  assert.match(r.messages.join(' '), /slukkede lag/);
});

test('DXF: blokke i blokke med skala, drejning og gitter samt gammel POLYLINE', () => {
  const r = parseDxf(dxfText(
    ...header(4),
    0, 'SECTION', 2, 'BLOCKS',
    0, 'BLOCK', 2, 'indre', 10, 0, 20, 0, 0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 10, 21, 0, 0, 'ENDBLK',
    0, 'BLOCK', 2, 'ydre', 10, 0, 20, 0, 0, 'INSERT', 2, 'indre', 8, '0', 10, 5, 20, 0, 41, 2, 42, 2, 0, 'ENDBLK',
    0, 'ENDSEC',
    ...entities(
      0, 'INSERT', 2, 'ydre', 8, 'C02', 10, 100, 20, 100, 50, 90, 70, 2, 71, 1, 44, 50,
      0, 'POLYLINE', 8, '0', 66, 1, 70, 1,
      0, 'VERTEX', 8, '0', 10, 200, 20, 100,
      0, 'VERTEX', 8, '0', 10, 240, 20, 100,
      0, 'VERTEX', 8, '0', 10, 240, 20, 130,
      0, 'SEQEND',
    ),
  ), ctx);
  assert.equal(r.shapes.length, 3);
  // Drejet 90 grader: linjen går opad fra (100,105) til (100,125); kopien ligger 50 længere oppe.
  box(r.shapes[0], [100, 460 - 125, 0, 20]);
  box(r.shapes[1], [100, 460 - 175, 0, 20]);
  assert.equal(r.shapes[0].layerId, 2);
  assert.ok(r.shapes[2].kind === 'path' && r.shapes[2].closed);
  box(r.shapes[2], [200, 330, 40, 30]);
});

const lbrn = (body: string, attrs = 'MirrorX="False" MirrorY="False"') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<LightBurnProject AppVersion="1.4" FormatVersion="1" ${attrs}>${body}</LightBurnProject>`;
const shape = (attrs: string, xform: string, body = '') => `<Shape ${attrs}><XForm>${xform}</XForm>${body}</Shape>`;

test('LightBurn: lagindstillinger, også 0, slået fra, hjælpelag og luft', () => {
  const r = parseLightBurn(lbrn(`
    <CutSetting type="Cut"><index Value="0"/><name Value="Skær"/><maxPower Value="80"/><minPower Value="20"/><speed Value="5"/><numPasses Value="3"/><kerf Value="0.1"/></CutSetting>
    <CutSetting type="Scan"><index Value="1"/><speed Value="300"/><maxPower Value="0"/><interval Value="0.1"/><angle Value="45"/></CutSetting>
    <CutSetting type="Cut"><index Value="2"/><speed Value="250"/><runBlower Value="0"/><doOutput Value="0"/></CutSetting>
    <CutSetting type="Tool"><index Value="30"/><name Value="T1"/></CutSetting>
    ${shape('Type="Rect" CutIndex="30" W="10" H="10"', '1 0 0 1 50 50')}`), ctx);
  const p = r.layerPatches!;
  assert.deepEqual([p[0].speed, p[0].power, p[0].passes, p[0].kerf, p[0].name], [300, 80, 3, 0.1, 'Skær']);
  assert.deepEqual([p[1].speed, p[1].power, p[1].mode, p[1].lineInterval, p[1].fillAngle], [18000, 0, 'fill', 0.1, 45]);
  assert.deepEqual([p[2].speed, p[2].airAssist, p[2].output], [15000, false, false]);
  assert.equal(p[30].output, false);
  assert.equal(r.shapes[0].layerId, 30);
});

test('LightBurn: drejning, gruppe, y-akse og MirrorY', () => {
  const r = parseLightBurn(lbrn(
    shape('Type="Rect" CutIndex="0" W="40" H="20" Cr="0"', '0 1 -1 0 100 100') +
    shape('Type="Group"', '1 0 0 1 200 50', `<Children>${shape('Type="Rect" CutIndex="0" W="10" H="10"', '1 0 0 1 0 0')}</Children>`) +
    shape('Type="Ellipse" CutIndex="0" Rx="30" Ry="10"', '0 1 -1 0 300 400') +
    shape('Type="Polygon" CutIndex="0" N="4" Rx="10" Ry="10"', '1 0 0 1 400 100'),
  ), ctx);
  box(r.shapes[0], [90, 340, 20, 40]);
  box(r.shapes[1], [195, 405, 10, 10]);
  box(r.shapes[2], [290, 30, 20, 60], 0.1);
  box(r.shapes[3], [390, 350, 20, 20]);
  const top = parseLightBurn(lbrn(shape('Type="Rect" CutIndex="0" W="10" H="10"', '1 0 0 1 100 50'), 'MirrorX="False" MirrorY="True"'), ctx);
  box(top.shapes[0], [95, 45, 10, 10]);
});

test('LightBurn: stier med Bezier, delte punktlister og gammel .lbrn', () => {
  const circle = 'V10 0c0x10c0y5.523c1x10c1y-5.523V0 10c0x-5.523c0y10c1x5.523c1y10V-10 0c0x-10c0y-5.523c1x-10c1y5.523V0 -10c0x5.523c0y-10c1x-5.523c1y-10';
  const r = parseLightBurn(lbrn(
    shape('Type="Path" CutIndex="0" VertID="0" PrimID="0"', '1 0 0 1 100 100', `<VertList>${circle}</VertList><PrimList>B0 1B1 2B2 3B3 0</PrimList>`) +
    shape('Type="Path" CutIndex="1" VertID="0" PrimID="0"', '1 0 0 1 200 100') +
    shape('Type="Path" CutIndex="0"', '1 0 0 1 300 100', '<VertList>V0 0c0x1c1x1V20 0c0x1c1x1V20 20c0x1c1x1V0 20c0x1c1x1</VertList><PrimList>LineClosed</PrimList>') +
    shape('Type="Path" CutIndex="0"', '1 0 0 1 400 100', '<V vx="0" vy="0"/><V vx="20" vy="0"/><V vx="20" vy="20"/><P T="L" p0="0" p1="1"/><P T="L" p0="1" p1="2"/><P T="L" p0="2" p1="0"/>'),
  ), ctx);
  assert.equal(r.shapes.length, 4);
  for (const s of r.shapes) assert.ok(s.kind === 'path' && s.closed);
  box(r.shapes[0], [90, 350, 20, 20], 0.05);
  box(r.shapes[1], [190, 350, 20, 20], 0.05);
  box(r.shapes[2], [300, 340, 20, 20]);
  box(r.shapes[3], [400, 340, 20, 20]);
});

test('LightBurn: tekst med BackupPath bruger kurverne; uden bliver den til tekst', () => {
  const r = parseLightBurn(lbrn(
    shape('Type="Text" CutIndex="0" Str="A" H="10" HasBackupPath="1"', '1 0 0 1 100 100',
      `<BackupPath Type="Path" CutIndex="0"><XForm>1 0 0 1 100 100</XForm><VertList>V0 0V7 0V3.5 10</VertList><PrimList>LineClosed</PrimList></BackupPath>`) +
    shape('Type="Text" CutIndex="0" Str="Blåbær" H="10" Font="Arial,-1,100,5,75,0" Ah="1" Av="1"', '1 0 0 1 300 100'),
  ), ctx);
  box(r.shapes[0], [100, 350, 7, 10]);
  const t = r.shapes[1];
  assert.ok(t.kind === 'text' && t.text === 'Blåbær' && t.fontSize === 10 && t.bold && !t.mirrored && t.rotation === 0);
  near(t.y, 355);
  near(t.x, 300 - (6 * 10 * 0.62) / 2);
});

test('.clb: mm/s ganges altid med 60, og 0 bevares', () => {
  const m = parseClb(`<?xml version="1.0"?><LightBurnLibrary><Material name="Krydsfiner"><Entry Thickness="3.5000" Desc="Skær">
    <CutSetting type="Cut"><speed Value="250"/><maxPower Value="0"/><runBlower Value="0"/></CutSetting></Entry></Material></LightBurnLibrary>`);
  assert.deepEqual([m[0].speed, m[0].power, m[0].airAssist, m[0].thickness], [15000, 0, false, '3,5 mm']);
  assert.throws(() => parseClb('hej'), /beskadiget|materialebibliotek/);
});

test('PLT: y vendes, PA med koordinater, linjeskift, CI, AA, SC og PE', () => {
  const f = parseHpgl('IN;SP1;PU0,0;PD;PA0,4000,2000,4000;PU;PA0,2000;PD1200,2000;PU;', ctx);
  box(f.shapes, [0, 360, 50, 100]);
  box(f.shapes[0], [0, 360, 50, 100]);
  const lines = parseHpgl('IN\nPU0,0\nPD400,0,400,400\nPU\n', ctx);
  box(lines.shapes, [0, 450, 10, 10]);
  const round = parseHpgl('IN;PU4000,4000;CI400;PU0,0;PD;PU800,400;PD;AA400,400,90;PU;', ctx);
  box(round.shapes[0], [90, 350, 20, 20]);
  box(round.shapes[1], [10, 440, 10, 10]);
  const scaled = parseHpgl('IN;IP0,0,4000,4000;SC0,100,0,100;PU0,0;PD50,50;PU;', ctx);
  box(scaled.shapes, [0, 410, 50, 50]);
  // PE: relativ (0,0)->(400,0) fra origo. 400 kodes som 800 = 12*64+32.
  const enc = (n: number) => {
    let v = n < 0 ? -n * 2 + 1 : n * 2;
    let s = '';
    while (v >= 64) { s += String.fromCharCode(63 + (v % 64)); v = Math.floor(v / 64); }
    return s + String.fromCharCode(191 + v);
  };
  const pe = parseHpgl(`IN;PE<=${enc(400)}${enc(400)}${enc(400)}${enc(0)}${enc(0)}${enc(-200)};`, ctx);
  box(pe.shapes, [10, 450, 10, 5]);
});

test('G-code: modale linjer, uden mellemrum, buer, tommer og G91', () => {
  const modal = parseGcode('M4\nG0 X10Y10\nG1 X30S500\nY30\nX10\nY10\nM5\n', ctx);
  assert.equal(modal.shapes.length, 1);
  assert.ok(modal.shapes[0].kind === 'path' && modal.shapes[0].closed);
  box(modal.shapes, [10, 430, 20, 20]);
  box(parseGcode('M3S500\nG1X10Y0\n', ctx).shapes, [0, 460, 10, 0]);
  box(parseGcode('G21 M3 S100\nG0 X10 Y10\nG2 X10 Y10 I10 J0 ; hel cirkel\n', ctx).shapes, [10, 440, 20, 20]);
  box(parseGcode('M3 S100\nG0 X0 Y0\nG3 X20 Y0 R10\n', ctx).shapes, [0, 460, 20, 10]);
  box(parseGcode('M3 S100\nG0 X0 Y0\nG2 X20 Y0 R10\n', ctx).shapes, [0, 450, 20, 10]);
  box(parseGcode('G20 G91 (tommer)\nM3 S1\nG0 X1 Y1\nG1 X1\nG1 Y1\n', ctx).shapes, [25.4, 460 - 50.8, 25.4, 25.4]);
  assert.throws(() => parseGcode('G0 X10\nG1 X20 S0\n', ctx), /tænder aldrig strålen/);
  // Ingen bevægelser uden stråle må blive til streger.
  assert.equal(parseGcode('M3 S0\nG1 X5\nS10\nG1 X10\nM5\nG1 X50\n', ctx).shapes.length, 1);
  assert.equal(shapeToPolylines(modal.shapes[0]).length, 1);
});
