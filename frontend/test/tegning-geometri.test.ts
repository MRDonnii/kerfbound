import assert from 'node:assert/strict';
import test from 'node:test';
import { CadShape, PathShape } from '../src/types';
import { booleanSelection } from '../src/geometry/edit';
import { createOffsetShapes } from '../src/geometry/offset';
import { adjustSlotThickness, createBlockShadow, createMultiOutline } from '../src/geometry/effects';
import { autoNestShapes } from '../src/geometry/nest';
import { getSelectionBounds, getShapeBounds, signedArea } from '../src/geometry/shapes';
import { area, box, circle, line, near, path, rect, simple, text } from './tegning-hjaelp';

const paths = (shapes: CadShape[]) => shapes.filter((s): s is PathShape => s.kind === 'path');

test('svejs er præcis på store emner og bevarer lag', () => {
  const a = rect(0, 0, 600, 300, { layerId: 2 });
  const b = rect(400, 150, 300, 300, { layerId: 2 });
  const out = booleanSelection([a, b], [a.id, b.id], 'union');
  assert.equal(out.shapes.length, 1);
  assert.equal(out.shapes[0].layerId, 2);
  box(out.shapes, [0, 0, 700, 450], 0.001);
  near(area(paths(out.shapes)), 600 * 300 + 300 * 300 - 200 * 150, 0.001);
});

test('udklip giver rigtige huller, og en ring beholder sit hul ved svejsning', () => {
  const plate = rect(0, 0, 600, 300);
  const hole = circle(300, 150, 2);
  const cut = booleanSelection([plate, hole], [plate.id, hole.id], 'subtract');
  const rings = paths(cut.shapes);
  assert.equal(rings.length, 2);
  assert.equal(rings[0].groupId, rings[1].groupId);
  const holeRing = rings.find((r) => signedArea(r.points) < 0)!;
  box([holeRing], [298, 148, 4, 4], 0.001);

  const extra = rect(700, 0, 50, 50);
  const welded = booleanSelection([...cut.shapes, extra], [rings[0].id, extra.id], 'union');
  assert.equal(welded.shapes.length, 3);
  near(area(paths(welded.shapes)), 600 * 300 - Math.PI * 4 + 2500, 0.1);
});

test('delte kanter og fælles hjørner', () => {
  const a = rect(0, 0, 10, 10);
  const b = rect(10, 0, 10, 10);
  const merged = booleanSelection([a, b], [a.id, b.id], 'union');
  assert.equal(merged.shapes.length, 1);
  assert.equal(paths(merged.shapes)[0].points.length, 4);
  const c = rect(10, 10, 10, 10);
  assert.equal(booleanSelection([a, c], [a.id, c.id], 'union').shapes.length, 2);
  assert.equal(booleanSelection([a, b], [a.id, b.id], 'intersect').message !== undefined, true);
  const d = rect(5, 0, 10, 10);
  near(area(paths(booleanSelection([a, d], [a.id, d.id], 'xor').shapes)), 100, 0.001);
  near(area(paths(booleanSelection([a, d], [a.id, d.id], 'intersect').shapes)), 50, 0.001);
});

test('streger og billeder slettes ikke af svejsning, og tekst på andet lag i gruppen bliver', () => {
  const a = rect(0, 0, 10, 10, { groupId: 'g' });
  const label = text(1, 1, 'A', { groupId: 'g', layerId: 1 });
  const b = rect(5, 5, 10, 10);
  const l = line(0, 20, 10, 20);
  const out = booleanSelection([a, label, b, l], [a.id, b.id, l.id], 'union');
  assert.deepEqual(out.shapes.map((s) => s.kind), ['path', 'text', 'line']);
  assert.ok(out.message);
});

test('offset: skarpe og runde hjørner, indad, og væk når den er for stor', () => {
  const r = rect(0, 0, 100, 50);
  const [sharp] = createOffsetShapes([r], 3, { corners: 'sharp' });
  box([sharp], [-3, -3, 106, 56], 0.001);
  assert.equal(sharp.points.length, 4);
  const [round] = createOffsetShapes([r], 3);
  near(area([round]), 5000 + 300 * 3 + Math.PI * 9, 0.3);
  const [inner] = createOffsetShapes([r], -3);
  box([inner], [3, 3, 94, 44], 0.001);
  assert.equal(createOffsetShapes([r], -30).length, 0);
});

test('offset af lukket kontur med gentaget slutpunkt har ingen pig', () => {
  const p = path([[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]]);
  const [out] = createOffsetShapes([p], 3, { corners: 'sharp' });
  box([out], [-3, -3, 26, 26], 0.001);
});

test('offset af huller går den rigtige vej', () => {
  const outer = rect(0, 0, 100, 100, { groupId: 'r' });
  const hole = rect(30, 30, 40, 40, { groupId: 'r' });
  const out = createOffsetShapes([outer, hole], 5, { corners: 'sharp' });
  assert.equal(out.length, 2);
  near(area(out), 110 * 110 - 30 * 30, 0.001);
  assert.equal(createOffsetShapes([outer, hole], 25).length, 1);
  assert.equal(createOffsetShapes([outer, hole], 5, { outerOnly: true }).length, 1);
});

test('offset med smal slids og spids stjerne giver ingen selvkryds', () => {
  const slot = path([[0, 0], [20, 0], [20, 30], [21, 30], [21, 0], [40, 0], [40, 40], [0, 40]]);
  const star = path(
    Array.from({ length: 10 }, (_, i): [number, number] => {
      const r = i % 2 === 0 ? 30 : 6;
      const a = (i * Math.PI) / 5;
      return [100 + Math.cos(a) * r, 100 + Math.sin(a) * r];
    })
  );
  for (const shape of [slot, star]) {
    for (const d of [3, -1]) {
      for (const corners of ['round', 'sharp'] as const) {
        for (const ring of createOffsetShapes([shape], d, { corners })) {
          assert.ok(simple(ring.points), `${shape.id} ${d} ${corners} krydser sig selv`);
        }
      }
    }
  }
  const [grown] = createOffsetShapes([slot], 3);
  box([grown], [-3, -3, 46, 46], 0.01);
});

test('slids bliver bredere i begge vægge uden at ændre ydre mål', () => {
  const u = path([[0, 0], [8, 0], [8, 20], [11, 20], [11, 0], [30, 0], [30, 40], [0, 40]]);
  const res = adjustSlotThickness([u], 3, 5);
  assert.equal(res.adjustedCount, 1);
  const pts = (res.shapes[0] as PathShape).points.map((p) => [p.x, p.y]);
  assert.deepEqual(pts.slice(1, 5), [[7, 0], [7, 20], [12, 20], [12, 0]]);
  box(res.shapes, [0, 0, 30, 40]);
  const hole = adjustSlotThickness([rect(10, 10, 3, 20)], 3, 3.2);
  box(hole.shapes, [9.9, 10, 3.2, 20]);
});

test('fingerhak bliver dybere uden at ændre ydre mål', () => {
  // To tænder på toppen, dybde 3, plus forsænket hjørne.
  const p = path([[3, 3], [10, 3], [10, 0], [20, 0], [20, 3], [30, 3], [30, 0], [40, 0], [40, 30], [3, 30]]);
  const res = adjustSlotThickness([p], 3, 4);
  const pts = (res.shapes[0] as PathShape).points.map((q) => [q.x, q.y]);
  assert.deepEqual(pts.slice(0, 7), [[3, 4], [10, 4], [10, 0], [20, 0], [20, 4], [30, 4], [30, 0]]);
  box(res.shapes, [3, 0, 37, 30]);
});

test('pakning holder grupper og huller samlet, springer låste over og melder for brede', () => {
  const ring = [circle(500, 500, 20), circle(500, 500, 8)];
  const tag = [rect(700, 10, 60, 24, { groupId: 'g' }), circle(708, 22, 2.5, { groupId: 'g' })];
  const locked = rect(5, 5, 50, 50, { locked: true });
  const hidden = rect(900, 900, 10, 10, { hidden: true });
  const long = rect(0, 1000, 1400, 700, { name: 'Bred' });
  const tall = rect(0, 300, 100, 500);
  const all = [...ring, ...tag, locked, hidden, long, tall];
  const res = autoNestShapes(all, 610);
  assert.deepEqual(res.tooWide, ['Bred']);
  assert.deepEqual(res.shapes.map((s) => s.id), all.map((s) => s.id));
  const [o, i, frame, hole, l, h] = res.shapes;
  const c = (s: CadShape) => getShapeBounds(s);
  near(c(o).minX + 20, c(i).minX + 8);
  near(c(hole).minX - c(frame).minX, 5.5);
  assert.equal(l, locked);
  assert.equal(h, hidden);
  const moved = [[o, i], [frame, hole], [res.shapes[7]]].map((u) => getSelectionBounds(u)!);
  near(moved[2].width, 500);
  for (const [n, a] of moved.entries()) {
    assert.ok(a.minX >= 4.99 && a.maxX <= 605.01, 'uden for rullen');
    for (const b of [...moved.slice(n + 1), c(locked)]) {
      assert.ok(a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY, 'overlap');
    }
  }
});

test('offset om en streg giver et omrids, og multi-omrids følger kun yderkanten', () => {
  const l = line(0, 0, 20, 0);
  const [around] = createOffsetShapes([l], 3);
  box([around], [-3, -3, 26, 6], 0.03);
  assert.equal(createOffsetShapes([l], -3).length, 0);
  const frame = [rect(0, 0, 50, 50, { groupId: 'r' }), rect(10, 10, 30, 30, { groupId: 'r' })];
  const outlines = createMultiOutline(frame, [2, 5], 2);
  assert.equal(outlines.length, 2);
  box([outlines[1]], [-5, -5, 60, 60], 0.001);
  assert.equal(createBlockShadow(frame, 3, 3, 4).length, 2);
});
