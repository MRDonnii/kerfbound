import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateExportGcode, generateFrameGcode, generateLaserGcode, LaserCamOptions } from '../src/geometry/laserCam';
import { createDefaultLayers, DEFAULT_LASER_OPTIONS, defaultLayerFor } from '../src/layers';
import { PixelBuffer } from '../src/imaging';
import { CadShape, ImageShape, LayerConfig } from '../src/types';

const opts = (patch: Partial<LaserCamOptions> = {}): LaserCamOptions => ({ ...DEFAULT_LASER_OPTIONS, returnToOrigin: false, ...patch });
const layers = (patch: Record<number, Partial<LayerConfig>> = {}) => {
  const l = createDefaultLayers();
  for (const [id, p] of Object.entries(patch)) l[+id] = { ...l[+id], ...p };
  return l;
};
const rect = (id: string, x: number, y: number, width: number, height: number, layerId = 0): CadShape => ({
  id, name: id, kind: 'rect', layerId, rotation: 0, x, y, width, height, cornerRadius: 0,
});
const circle = (id: string, cx: number, cy: number, r: number, layerId = 0): CadShape => ({
  id, name: id, kind: 'ellipse', layerId, rotation: 0, cx, cy, rx: r, ry: r,
});

interface Move { a: [number, number]; b: [number, number]; s: number; rapid: boolean }
/** Lille GRBL-fortolker: modal G0/G1, M3/M4/M5, S. */
function run(gcode: string): Move[] {
  let x = 0, y = 0, s = 0, g = 0, on = false;
  const moves: Move[] = [];
  for (const raw of gcode.split('\n')) {
    const line = raw.split(';')[0];
    let nx = x, ny = y, moved = false;
    for (const [, c, v] of line.matchAll(/([A-Z])\s*(-?[\d.]+)/g)) {
      const n = Number(v);
      if (c === 'G') {
        assert.ok([0, 1, 21, 90, 92, 92.1].includes(n), `ulovlig G${n}`);
        if (n === 0 || n === 1) g = n;
      }
      if (c === 'M') { if (n === 3 || n === 4) on = true; if (n === 5) on = false; }
      if (c === 'S') s = n;
      if (c === 'X') { nx = n; moved = true; }
      if (c === 'Y') { ny = n; moved = true; }
    }
    if (moved && !line.includes('G92')) {
      moves.push({ a: [x, y], b: [nx, ny], s: on && g === 1 ? s : 0, rapid: g === 0 });
      x = nx; y = ny;
    }
  }
  return moves;
}
const burns = (g: string) => run(g).filter((m) => m.s > 0);
const extent = (moves: Move[]) => {
  const xs = moves.flatMap((m) => [m.a[0], m.b[0]]), ys = moves.flatMap((m) => [m.a[1], m.b[1]]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
const length = (moves: Move[]) => moves.reduce((n, m) => n + Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]), 0);
const near = (actual: number[], expected: number[], tol = 0.01) =>
  expected.forEach((v, i) => assert.ok(Math.abs(actual[i] - v) <= tol, `${actual} != ${expected}`));

test('absolut: bordets mm, ren G90 og S efter laserens maksimum', () => {
  const job = generateLaserGcode([rect('a', 200, 100, 60, 30)], layers(), opts({ maxS: 255 }));
  assert.ok(!/G9[123]|G53|Z/.test(job.gcode));
  near(extent(burns(job.gcode)), [200, 330, 260, 360]);
  assert.equal(burns(job.gcode)[0].s, 217);
  assert.equal(job.maxPowerPct, 85.1);
  assert.equal(job.usesAir, true);
  near([job.cutDistanceMm], [180]);
});

test('user-origin og current: ankerpunktet er (0,0), og rammen er samme sted', () => {
  const shapes = [rect('a', 200, 100, 60, 30), rect('t1', 0, 0, 400, 400, 30), rect('off', 500, 10, 5, 5, 5)];
  const l = layers({ 5: { output: false } });
  for (const startFrom of ['user-origin', 'current'] as const) {
    for (const [anchor, box] of [['bl', [0, 0, 60, 30]], ['tr', [-60, -30, 0, 0]], ['mc', [-30, -15, 30, 15]]] as const) {
      const o = opts({ startFrom, originAnchor: anchor });
      near(extent(burns(generateLaserGcode(shapes, l, o).gcode)), [...box]);
      near(extent(burns(generateFrameGcode(shapes, l, o, 1).gcode)), [...box]);
    }
    const frame = run(generateFrameGcode(shapes, l, opts({ startFrom }), 0).gcode);
    near(frame[frame.length - 1].b, [0, 0]);
  }
  near(extent(burns(generateFrameGcode(shapes, l, opts(), 1).gcode)), [200, 330, 260, 360]);
  const file = generateExportGcode(shapes, l, opts({ startFrom: 'current' })).gcode;
  assert.match(file, /G90\nG92 X0 Y0\n/);
  assert.ok(file.endsWith('G92.1'));
});

test('fyld: lige/ulige over hele laget, huller står fri, tilløb uden stråle', () => {
  const l = layers({ 1: { lineInterval: 1, overscan: 5 } });
  const job = generateLaserGcode([rect('o', 100, 100, 40, 40, 1), rect('i', 110, 110, 20, 20, 1)], l, opts());
  const b = burns(job.gcode);
  near(extent(b), [100, 320.5, 140, 359.5]);
  near([length(b)], [1200], 0.1);
  assert.ok(!b.some((m) => Math.abs(m.a[1] - 340) < 9.6 && Math.min(m.a[0], m.b[0]) < 129.9 && Math.max(m.a[0], m.b[0]) > 110.1));
  near(extent(run(job.gcode).filter((m) => !m.rapid)), [97.5, 320.5, 142.5, 359.5]);
  assert.ok(new Set(b.map((m) => Math.sign(m.b[0] - m.a[0]))).size === 2, 'begge retninger');
});

test('tilløb forkortes ved bordets kant og meldes', () => {
  const job = generateLaserGcode([rect('o', 0, 100, 20, 10, 1)], layers(), opts());
  assert.ok(extent(run(job.gcode).filter((m) => !m.rapid))[0] >= 0);
  assert.ok(job.warnings.some((w) => w.includes('Tilløbet er forkortet')));
});

test('offset-fyld går indad og respekterer huller', () => {
  const l = layers({ 1: { mode: 'offset-fill', lineInterval: 1 } });
  const job = generateLaserGcode([rect('o', 100, 100, 40, 40, 1), rect('i', 115, 115, 10, 10, 1)], l, opts());
  const b = burns(job.gcode);
  near(extent(b), [100, 320, 140, 360]);
  for (const m of b) {
    for (const [x, y] of [m.a, m.b]) assert.ok(!(x > 115.01 && x < 124.99 && y > 335.01 && y < 344.99), `i hullet ${x},${y}`);
  }
  // Ringareal 1500 mm² med 1 mm mellem ringene giver omkring 1500 mm streg.
  assert.ok(length(b) > 1350 && length(b) < 1750, `${length(b)}`);
});

test('kerf: ydre udad, huller indad, negativ modsat', () => {
  const shapes = [rect('o', 100, 100, 60, 60), circle('h', 130, 130, 10)];
  for (const [kerf, outer, hole] of [[0.5, 61, 19], [-0.5, 59, 21]]) {
    const b = burns(generateLaserGcode(shapes, layers({ 0: { kerf, airAssist: false } }), opts()).gcode);
    const inner = b.filter((m) => Math.hypot(m.a[0] - 130, m.a[1] - 330) < 15);
    const rest = b.filter((m) => !inner.includes(m));
    near([extent(rest)[2] - extent(rest)[0], extent(inner)[2] - extent(inner)[0]], [outer, hole], 0.05);
  }
});

const firstIndex = (moves: Move[], pred: (x: number, y: number) => boolean) => moves.findIndex((m) => pred(...m.b));

test('huller skæres før yderkanten, også med ens huller', () => {
  const shapes = [rect('plade', 100, 100, 200, 100), ...[0, 1, 2, 3].map((i) => circle(`h${i}`, 130 + i * 45, 150, 10))];
  const b = burns(generateLaserGcode(shapes, layers(), opts()).gcode);
  const outer = firstIndex(b, (x) => Math.abs(x - 100) < 0.01 || Math.abs(x - 300) < 0.01);
  assert.equal(b.length - outer, 4, 'yderkanten er de sidste fire streger');
});

test('en kontur med indhold på et senere lag venter', () => {
  const l = layers({ 0: { order: 0 }, 1: { order: 5 } });
  const b = burns(generateLaserGcode([rect('o', 100, 100, 40, 40), rect('g', 110, 110, 10, 10, 1)], l, opts()).gcode);
  assert.equal(b[0].s, 350, 'graveringen først');
  assert.equal(b[b.length - 1].s, 850);
});

test('holdebroer: mindst to pr. lukket kontur, jævnt fordelt', () => {
  const l = layers({ 0: { tabsEnabled: true, tabSize: 1, tabSpacing: 40 } });
  const job = generateLaserGcode([circle('c', 100, 100, 5)], l, opts());
  const cut = run(job.gcode).filter((m) => !m.rapid);
  const gaps = cut.filter((m) => m.s === 0);
  near([length(gaps)], [2], 0.02);
  const mids = gaps.map((m) => Math.atan2((m.a[1] + m.b[1]) / 2 - 360, (m.a[0] + m.b[0]) / 2 - 100));
  const spread = Math.abs(Math.max(...mids) - Math.min(...mids));
  assert.ok(spread > 2.8 && spread < 3.5, `${spread}`);
});

/** Sort venstre halvdel, gennemsigtig højre halvdel. */
function half(width = 40, height = 20): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width / 2; x++) data[(y * width + x) * 4 + 3] = 255;
  return { width, height, data };
}
const image = (patch: Partial<ImageShape> = {}): ImageShape => ({
  id: 'img', name: 'foto', kind: 'image', layerId: 3, rotation: 0, x: 100, y: 100, width: 40, height: 20,
  dataUrl: '', naturalWidth: 40, naturalHeight: 20, dither: 'threshold', dpi: 254, contrast: 0, brightness: 0,
  gamma: 1, invert: false, threshold: 128, ...patch,
});
const engrave = (shape: ImageShape, patch: Partial<LayerConfig> = {}) =>
  generateLaserGcode([shape], layers({ 3: { lineInterval: 0.5, ...patch } }), opts(), { img: half() });

test('billede: tilløb uden stråle, linjeafstand, spejling og drejning', () => {
  const job = engrave(image());
  near(extent(burns(job.gcode)), [100, 340.25, 120, 359.75], 0.11);
  assert.equal(new Set(burns(job.gcode).map((m) => m.a[1])).size, 40);
  assert.ok(extent(run(job.gcode).filter((m) => !m.rapid))[0] < 99);
  near(extent(burns(engrave(image({ flipX: true })).gcode)), [120, 340.25, 140, 359.75], 0.11);
  // 90°: midten (120,110) bliver, bredde og højde byttes, og den sorte venstre side havner øverst.
  near(extent(burns(engrave(image({ rotation: 90 })).gcode)), [110, 350, 130, 369.75], 0.3);
});

test('gennemsigtigt brændes aldrig, heller ikke negativt', () => {
  const job = engrave(image({ invert: true }));
  assert.equal(job.blocked, true, 'sort motiv vendt til hvidt giver intet');
  for (const dither of ['jarvis', 'grayscale', 'halftone'] as const) {
    const b = burns(engrave(image({ invert: true, dither, brightness: 60 })).gcode);
    assert.ok(b.length && extent(b)[2] <= 120.01, dither);
  }
});

test('gråtone bruger mindste effekt', () => {
  const data = new Uint8ClampedArray([230, 230, 230, 255]);
  const job = generateLaserGcode([image({ dither: 'grayscale' })], layers({ 3: { minPower: 20, power: 60 } }), opts(), {
    img: { width: 1, height: 1, data },
  });
  assert.equal(burns(job.gcode)[0].s, 240);
});

test('stort billede regnes som sammenhængende stykker', () => {
  const data = new Uint8ClampedArray(2000 * 1500 * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const t = Date.now();
  const job = generateLaserGcode([image({ width: 400, height: 300, dpi: 318 })], layers({ 3: { lineInterval: 0.2 } }), opts(), {
    img: { width: 2000, height: 1500, data },
  });
  assert.equal(job.blocked, false);
  assert.ok(job.segments.count < 8000, `${job.segments.count}`);
  assert.ok(Date.now() - t < 8000);
});

test('tom, intet valgt, uden for bordet og billede på skærelag', () => {
  for (const job of [
    generateLaserGcode([rect('t', 1, 1, 5, 5, 30)], layers(), opts()),
    generateLaserGcode([rect('a', 1, 1, 5, 5)], layers(), opts({ cutSelectedOnly: true, selectedIds: [] })),
    generateLaserGcode([rect('a', 800, 1, 20, 5)], layers(), opts()),
    generateLaserGcode([image({ layerId: 0 })], layers(), opts(), { img: half() }),
    generateLaserGcode([rect('a', 1, 1, 5, 5)], layers(), opts({ startFrom: 'current', originPosition: { x: 808, y: 5 } })),
  ]) {
    assert.equal(job.blocked, true, job.warnings.join());
    assert.equal(job.gcode, '');
    assert.ok(job.warnings.length);
  }
  const chosen = generateLaserGcode([rect('a', 10, 10, 5, 5), rect('b', 50, 50, 5, 5)], layers(), opts({ cutSelectedOnly: true, selectedIds: ['b'] }));
  near(extent(burns(chosen.gcode)), [50, 405, 55, 410]);
});

test('tidsestimat regner acceleration med', () => {
  // 100 mm ved 6000 mm/min og 500 mm/s²: 1,0 s + 0,2 s.
  const line: CadShape = { id: 'l', name: 'l', kind: 'line', layerId: 0, rotation: 0, x1: 0, y1: 460, x2: 100, y2: 460 };
  near([generateLaserGcode([line], layers({ 0: { speed: 6000 } }), opts()).estimatedSeconds], [1.2], 0.001);
});

test('standardlag', () => {
  const l = createDefaultLayers();
  assert.equal(l[defaultLayerFor('image')].mode, 'image');
  for (const kind of ['text', 'qr', 'barcode'] as const) assert.equal(l[defaultLayerFor(kind)].mode, 'fill');
  assert.equal(defaultLayerFor('rect'), 0);
  assert.ok(Object.values(l).every((x) => x.id === 0 || (x.order ?? 0) < (l[0].order ?? 0) || x.isTool));
});
