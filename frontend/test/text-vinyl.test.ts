import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getShapeBounds, shapeToPolylines } from '../src/geometry/shapes';
import { buildVinylDesign } from '../src/geometry/vinylCam';
import { generateLaserGcode } from '../src/geometry/laserCam';
import { createDefaultLayers, DEFAULT_LASER_OPTIONS, DEFAULT_VINYL_CONFIG } from '../src/layers';
import { ensureTextOutlines, getTextOutline, subscribeTextOutlines } from '../src/textOutline';
import { resolveVectorizedShapes } from '../src/textVector';
import { CadShape, TextShape } from '../src/types';

// Falsk server efter kontrakten: et »L« og en prik, y nedad fra tekstboksens øverste venstre hjørne.
const calls: unknown[] = [];
Object.assign(globalThis, {
  window: globalThis,
  fetch: async (_url: string, init: { body: string }) => {
    const req = JSON.parse(init.body);
    calls.push(req);
    const none = req.text === '€';
    return new Response(
      JSON.stringify({
        contours: none ? [] : [
          [[0, 0], [2, 0], [2, 8], [8, 8], [8, 10], [0, 10]],
          [[10, 8], [12, 8], [12, 10], [10, 10]],
        ],
        width: 12, height: 12, baseline: 10, family_used: 'DejaVu Sans', missing: none ? ['€'] : [],
      })
    );
  },
});
const text = (patch: Partial<TextShape> = {}): TextShape => ({
  id: 't', name: 'Tekst', kind: 'text', layerId: 1, rotation: 0, x: 100, y: 100, text: 'L.', fontSize: 10,
  fontFamily: 'sans-serif', letterSpacing: 0, ...patch,
});

test('tekst: omrids hentes én gang, ingen kasse uden omrids, retvendt, drejet om ét punkt', async () => {
  assert.deepEqual(shapeToPolylines(text()), []);
  let notified = 0;
  subscribeTextOutlines(() => notified++);
  const [a, b] = await Promise.all([ensureTextOutlines([text()]), ensureTextOutlines([text({ x: 5 })])]);
  assert.equal(a.failed.length + b.failed.length, 0);
  assert.deepEqual([calls.length, notified], [1, 1]);
  assert.deepEqual(calls[0], { text: 'L.', family: 'sans-serif', size: 10, bold: false, italic: false, letter_spacing: 0, line_height: 1.2, align: 'left' });
  assert.equal(getTextOutline(text())!.width, 12);
  assert.deepEqual([getShapeBounds(text()).width, getShapeBounds(text()).height], [12, 12]);

  // Foden af L'et er nederst på bordet (laveste maskin-y har den brede streg).
  const job = generateLaserGcode([text()], createDefaultLayers(), { ...DEFAULT_LASER_OPTIONS, returnToOrigin: false });
  const widths = new Map<number, number>();
  for (let i = 0; i < job.segments.count; i++) {
    const [x1, y1, x2] = job.segments.xy.subarray(i * 4, i * 4 + 3);
    if (job.segments.power[i] && x1 < 109) widths.set(y1, (widths.get(y1) ?? 0) + Math.abs(x2 - x1));
  }
  const rows = [...widths].sort((p, q) => p[0] - q[0]);
  assert.ok(rows[0][1] < 2.1 && rows[rows.length - 1][1] > 7.9);

  const rotated = shapeToPolylines(text({ rotation: 90 }));
  assert.deepEqual(rotated[1].points[0], { x: 104, y: 110 });
  assert.equal(shapeToPolylines(text({ mirrored: true }))[0].points[0].x, 112);
  const paths = await resolveVectorizedShapes([text({ rotation: 90 })]);
  assert.equal(paths.length, 2);
  assert.ok(paths.every((p) => p.kind === 'path' && p.rotation === 0 && p.closed));
});

test('tekst uden tegn eller svar stopper jobbet', async () => {
  const bad = text({ text: '€' });
  assert.equal((await ensureTextOutlines([bad, text({ text: '  ' })])).failed.length, 1);
  const job = generateLaserGcode([bad], createDefaultLayers(), DEFAULT_LASER_OPTIONS);
  assert.equal(job.gcode, '');
  assert.ok(job.warnings[0].includes('kunne ikke laves til bogstaver'));
  await assert.rejects(resolveVectorizedShapes([bad]), /kunne ikke laves/);
});

const rect = (id: string, x: number, y: number, width: number, height: number, layerId = 0): CadShape => ({
  id, name: id, kind: 'rect', layerId, rotation: 0, x, y, width, height, cornerRadius: 0,
});
const circle: CadShape = { id: 'c', name: 'c', kind: 'ellipse', layerId: 0, rotation: 0, cx: 100, cy: 100, rx: 50, ry: 50 };
const vinyl = (shapes: CadShape[], patch = {}, options = {}) =>
  buildVinylDesign(shapes, { ...DEFAULT_VINYL_CONFIG, ...patch }, createDefaultLayers(), options);

test('afpilningslinjer går uden om motivet', () => {
  const job = vinyl([circle, { ...circle, id: 'd', cx: 230 }], { weedingLines: true, weedingVertical: true }).jobs[0];
  const lines = job.preview.segments.filter((s) => s.kind === 'weed-line');
  assert.ok(lines.length >= 2);
  for (const s of lines) {
    for (let t = 0; t <= 1; t += 0.01) {
      const x = s.from.x + (s.to.x - s.from.x) * t, y = s.from.y + (s.to.y - s.from.y) * t;
      for (const cx of [55, 185]) assert.ok(Math.hypot(x - cx, y - 55) > 50.9, `${x},${y}`);
    }
  }
});

test('alle felter, forbrug og pris ved kopier, samt hvad der udelades', () => {
  const hidden = { ...rect('h', 0, 0, 5, 5), hidden: true };
  const result = vinyl([rect('a', 10, 10, 100, 50), hidden, rect('t', 0, 0, 900, 900, 30)], { copies: 5, columns: 2, foilPricePerSqm: 100 });
  const job = result.jobs[0];
  assert.deepEqual(Object.keys(job.settings).sort(), ['area_x', 'area_y', 'blade_offset', 'columns', 'copies', 'inside_first', 'machine_width', 'mirror', 'overcut', 'return_to_origin', 'rotation', 'scale', 'spacing', 'weed', 'x', 'y']);
  assert.deepEqual([job.design.width, job.design.height], [110, 60]);
  assert.equal(result.usedLengthMm, 190);
  assert.equal(Math.round(result.priceKr * 100) / 100, 11.59);
  assert.equal(job.preview.widthMm, 225);
  assert.equal(result.warnings.length, 2);
  // 5 × (motiv 300 mm + ramme 340 mm + 2 × 0,3 mm overskæring) ved 30 mm/s.
  assert.ok(Math.abs(job.preview.cutDistanceMm - 3203) < 1);
  const p = job.preview;
  const travelAndCut = (p.cutDistanceMm + p.travelDistanceMm) / 30;
  assert.ok(p.estimatedSeconds > travelAndCut && p.estimatedSeconds < travelAndCut + 2, `${p.estimatedSeconds} ${travelAndCut}`);
  assert.equal(vinyl([rect('a', 0, 0, 400, 50)], { columns: 2, copies: 2 }).blocked, true);
  assert.equal(vinyl([rect('a', 0, 0, 40, 50), rect('b', 0, 60, 20, 20, 2)], { colorFilter: 2, weed: 0 }).jobs[0].design.width, 20);
  const dry = vinyl([rect('a', 0, 0, 40, 50)], {}, { frame: true }).jobs[0];
  assert.ok(dry.dry && dry.frame && dry.preview.segments.every((s) => !s.cut));
});

test('spejling og rotation ligger i konturerne, y opad', () => {
  const tri: CadShape = { id: 'p', name: 'p', kind: 'path', layerId: 0, rotation: 0, closed: true, points: [{ x: 0, y: 0 }, { x: 30, y: 10 }, { x: 0, y: 10 }] };
  const first = (patch = {}, options = {}) => vinyl([tri], { weed: 0, ...patch }, options).jobs[0].design.paths[0].slice(0, 3);
  assert.deepEqual(first(), [[0, 10], [30, 0], [0, 0]]);
  assert.deepEqual(first({ mirrorX: true }), [[30, 10], [0, 0], [30, 0]]);
  assert.deepEqual(first({}, { rotation: 90, scale: 2 }), [[20, 60], [0, 0], [0, 60]]);
});

test('bane-deling giver et job pr. bane med overlap', () => {
  const result = vinyl([rect('a', 0, 0, 900, 100)], { areaX: 610, tileOverlap: 10 });
  assert.equal(result.jobs.length, 2);
  assert.deepEqual(result.jobs.map((j) => j.nameSuffix), [' (bane 1 af 2)', ' (bane 2 af 2)']);
  // Bane 1: 0..600, bane 2: 590..900.
  assert.deepEqual(result.jobs.map((j) => j.design.width), [610, 320]);
  // En U-form over skellet bliver til to lukkede stykker i den ene bane.
  const u: CadShape = { id: 'u', name: 'u', kind: 'path', layerId: 0, rotation: 0, closed: true, points: [[0, 0], [900, 0], [900, 30], [100, 30], [100, 70], [900, 70], [900, 100], [0, 100]].map(([x, y]) => ({ x, y })) };
  const lanes = vinyl([u], { areaX: 610, weed: 0 }).jobs;
  assert.deepEqual(lanes.map((j) => j.design.paths.length), [1, 2]);
});

test('QR-felter smeltes sammen, og billeder skæres ikke', () => {
  const cell = (id: string, x: number, y: number): CadShape => ({ ...rect(id, x, y, 2, 2), name: 'QR-kode', groupId: 'q' });
  const image = { id: 'i', name: 'i', kind: 'image', layerId: 0, rotation: 0, x: 0, y: 0, width: 5, height: 5 } as CadShape;
  const result = vinyl([cell('a', 0, 0), cell('b', 2, 0), cell('c', 0, 2), cell('d', 4, 2), image], { weed: 0 });
  assert.equal(result.jobs[0].design.paths.length, 2);
  assert.ok(result.warnings.some((w) => w.includes('billede')));
});
