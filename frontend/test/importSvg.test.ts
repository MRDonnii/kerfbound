import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSvg } from '../src/geometry/svgImport';
import { getShapeBounds, getSelectionBounds } from '../src/geometry/shapes';
import { createDefaultLayers } from '../src/layers';
import { base64Encode } from '../src/importGeom';

const ctx = { layers: createDefaultLayers(), activeLayerId: 5, bedWidth: 810, bedHeight: 460 };
const near = (a: number, b: number, tol = 0.03) => assert.ok(Math.abs(a - b) <= tol, `${a} skulle være ${b}`);
const size = (svg: string) => {
  const b = getSelectionBounds(parseSvg(svg, ctx).shapes)!;
  return [b.width, b.height];
};
const svg = (body: string, attrs = 'width="100mm" height="50mm" viewBox="0 0 100 50"') =>
  `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ${attrs}>${body}</svg>`;

test('mm, pixel, tommer og Illustrator giver rigtige mål', () => {
  const rect = (w: number, h: number) => `<rect width="${w}" height="${h}" stroke="#000" fill="none"/>`;
  for (const [attrs, w, h] of [
    ['width="100mm" height="50mm" viewBox="0 0 377.953 188.976"', 377.953, 188.976],
    ['width="377.953" height="188.976"', 377.953, 188.976],
    ['width="10cm" height="5cm" viewBox="0 0 100 50"', 100, 50],
    ['width="3.937in" height="1.9685in" viewBox="0 0 100 50"', 100, 50],
    ['width="283.465pt" height="141.732pt" viewBox="0 0 283.465 141.732"', 283.465, 141.732],
  ] as [string, number, number][]) {
    const [a, b] = size(svg(rect(w, h), attrs));
    near(a, 100);
    near(b, 50);
  }
  const illustrator = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_svg "http://www.w3.org/2000/svg">
]>
<svg version="1.1" id="Lag_1" xmlns="&ns_svg;" x="0px" y="0px" viewBox="0 0 283.46 141.73" style="enable-background:new 0 0 283.46 141.73;" xml:space="preserve">
<style type="text/css">
	.st0{fill:none;stroke:#FF0000;stroke-width:0.25;stroke-miterlimit:10;}
</style>
<rect class="st0" width="283.46" height="141.73"/>
</svg>`;
  const r = parseSvg(illustrator, ctx);
  near(r.shapes[0].kind === 'rect' ? r.shapes[0].width : 0, 100);
  assert.equal(r.shapes[0].layerId, 2);
});

test('Inkscape: indlejrede transforms, lag, stil og skjulte elementer', () => {
  const r = parseSvg(svg(`
    <sodipodi:namedview id="n"/>
    <defs><clipPath id="c"><rect width="100" height="50"/></clipPath><rect id="skabelon" width="3" height="3" stroke="red"/></defs>
    <g inkscape:groupmode="layer" inkscape:label="Lag 1" transform="translate(10,5)">
      <g transform="scale(2)"><rect x="1" y="2" width="10" height="5" style="fill:none;stroke:#0000ff"/></g>
      <rect width="4" height="4" style="display:none;stroke:#000"/>
      <rect width="4" height="4" visibility="hidden"/>
      <rect width="4" height="4" opacity="0"/>
      <g style="display:none"><circle r="5"/></g>
      <text x="1" y="1">Hej</text>
      <use xlink:href="#skabelon" x="30" y="20"/>
    </g>`), ctx);
  assert.equal(r.shapes.length, 2);
  const [a, b] = r.shapes.map(getShapeBounds);
  [a.minX, a.minY, a.width, a.height].forEach((v, i) => near(v, [12, 9, 20, 10][i]));
  [b.minX, b.minY, b.width].forEach((v, i) => near(v, [40, 25, 3][i]));
  assert.deepEqual(r.shapes.map((s) => s.layerId), [1, 2]);
  assert.match(r.messages.join(' '), /tekstfelt er ikke importeret/);
});

test('matrix, rotate om punkt, skew og preserveAspectRatio', () => {
  const [w, h] = size(svg('<rect width="20" height="10" transform="rotate(90 10 5)"/>'));
  near(w, 10);
  near(h, 20);
  const [w2, h2] = size(svg('<rect width="10" height="10" transform="skewX(45)"/>'));
  near(w2, 20);
  near(h2, 10);
  // viewBox 100x50 ind i 200x200 mm: meet skalerer 2x, none strækker 4x i højden.
  near(size(svg('<rect width="100" height="50"/>', 'width="200mm" height="200mm" viewBox="0 0 100 50"'))[1], 100);
  near(size(svg('<rect width="100" height="50"/>', 'width="200mm" height="200mm" viewBox="0 0 100 50" preserveAspectRatio="none"'))[1], 200);
});

test('alle stikommandoer, også buer og relative', () => {
  const circle = parseSvg(svg('<path d="M30 25 A20 20 0 1 0 70 25 A20 20 0 1 0 30 25 Z" stroke="black"/>'), ctx).shapes;
  assert.equal(circle.length, 1);
  const b = getShapeBounds(circle[0]);
  near(b.width, 40);
  near(b.height, 40);
  // Største afvigelse fra cirklen højst 0,02 mm, og ikke unødigt mange punkter.
  const pts = circle[0].kind === 'path' ? circle[0].points : [];
  for (let i = 0; i < pts.length; i++) {
    const q = pts[(i + 1) % pts.length];
    near(Math.hypot((pts[i].x + q.x) / 2 - 50, (pts[i].y + q.y) / 2 - 25), 20, 0.02);
  }
  assert.ok(pts.length < 200, `${pts.length} punkter`);
  // Sammenklistrede bue-flag og tal, som SVG-optimering skriver dem.
  near(size(svg('<path d="M10 10a10 10 0 0120 0z"/>'))[0], 20);
  near(size(svg('<path d="m10,10 h20 v10 q-5 5-10 0 t-10 0 z"/>'))[0], 20);
  const s = size(svg('<path d="M0 25 C0 0 50 0 50 25 S100 50 100 25"/>'));
  near(s[0], 100);
  near(s[1], 37.5);
  const two = parseSvg(svg('<path d="M0 0h40v40H0z m10 10h20v20h-20z"/>'), ctx).shapes;
  assert.equal(two.length, 2);
  assert.ok(two[0].groupId && two[0].groupId === two[1].groupId);
});

test('rect med rx/ry, cirkel, ellipse, linje og streger', () => {
  const r = parseSvg(svg(`
    <rect x="0" y="0" width="30" height="20" rx="4"/>
    <circle cx="50" cy="10" r="10" transform="translate(5 0)"/>
    <ellipse cx="80" cy="30" rx="10" ry="5" transform="rotate(30 80 30)"/>
    <line x1="0" y1="40" x2="50" y2="40" stroke="#00ff00"/>
    <polyline points="0,45 10,45 10,50" fill="none" stroke="#000"/>
    <polygon points="20 45 30 45 30 50"/>`), ctx);
  assert.deepEqual(r.shapes.map((s) => s.kind), ['rect', 'ellipse', 'ellipse', 'line', 'path', 'path']);
  const [rect, c, e, line] = r.shapes;
  assert.ok(rect.kind === 'rect' && rect.cornerRadius === 4);
  assert.ok(c.kind === 'ellipse' && c.cx === 55 && c.rx === 10);
  assert.ok(e.kind === 'ellipse');
  near(e.rx, 10);
  near(e.ry, 5);
  near(e.rotation, 30);
  assert.equal(line.layerId, 3);
  assert.equal(r.shapes[0].layerId, 5, 'uden farve bruges det valgte lag');
});

test('farver fra klasser og stil bliver til lag; streg og fyld hver for sig', () => {
  const r = parseSvg(svg(`<style>.skaer{stroke:#f00;fill:none} #g{fill:#000}</style>
    <rect class="skaer" width="10" height="10"/>
    <rect id="g" x="20" width="10" height="10"/>
    <rect x="40" width="10" height="10" fill="#000" stroke="rgb(255,0,0)"/>
    <rect x="60" width="10" height="10" fill="#fff" stroke="#00f"/>
    <rect x="80" width="10" height="10" fill="none" stroke="none"/>`), ctx);
  assert.deepEqual(r.shapes.map((s) => s.layerId), [2, 0, 2, 0, 1]);
});

test('indlejret billede bliver til et billedobjekt', () => {
  const png = new Uint8Array(33);
  png.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 40, 0, 0, 0, 20]);
  const r = parseSvg(svg(`<image x="10" y="5" width="40" height="40" xlink:href="data:image/png;base64,${base64Encode(png)}"/>`), ctx);
  const img = r.shapes[0];
  assert.ok(img.kind === 'image');
  assert.deepEqual([img.x, img.y, img.width, img.height, img.naturalWidth], [10, 15, 40, 20, 40]);
});

test('beskadiget SVG giver dansk fejl', () => {
  assert.throws(() => parseSvg('<svg><rect', ctx), /afbrudt eller beskadiget/);
  assert.throws(() => parseSvg('<html></html>', ctx), /ikke en SVG/);
});
