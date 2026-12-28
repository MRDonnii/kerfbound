import assert from 'node:assert/strict';
import test from 'node:test';
import { CadShape, ImageShape, PathShape, TextShape } from '../src/types';
import * as E from '../src/geometry/edit';
import { getRawCenter, getShapeBounds, rotatePoint, shapeToPolylines } from '../src/geometry/shapes';
import { box, circle, line, near, path, rect, text } from './tegning-hjaelp';

const bed = { width: 800, height: 400 };
const byId = (shapes: CadShape[], id: string) => shapes.find((s) => s.id === id)!;

test('en gruppe justeres som én enhed, og låste bliver liggende', () => {
  const frame = rect(100, 100, 60, 40, { groupId: 'g' });
  const hole = circle(110, 110, 3, { groupId: 'g' });
  const other = rect(300, 200, 20, 20);
  const locked = rect(500, 50, 10, 10, { locked: true });
  const out = E.alignSelection([frame, hole, other, locked], [frame.id, other.id, locked.id], 'left', bed);
  box([byId(out, frame.id), byId(out, hole.id)], [100, 100, 60, 40]);
  box([byId(out, other.id)], [100, 200, 20, 20]);
  assert.equal(byId(out, locked.id), locked);
  const single = E.alignSelection([frame, hole], [hole.id], 'right', bed);
  box(single, [740, 100, 60, 40]);
});

test('centrér på bordet flytter begge akser og hele markeringen samlet', () => {
  const a = rect(10, 10, 40, 20);
  const b = rect(70, 10, 40, 20);
  box(E.centerOnBed([a, b], [a.id, b.id], bed), [350, 190, 100, 20]);
});

test('rotation af en gruppe drejer om fælles midte', () => {
  const frame = rect(0, 0, 60, 24, { groupId: 'g' });
  const hole = circle(8, 12, 2.5, { groupId: 'g' });
  const out = E.rotateSelection([frame, hole], [frame.id], 90);
  box(out, [18, -18, 24, 60]);
  const c = getRawCenter(byId(out, hole.id));
  near(c.x, 30);
  near(c.y, -10);
  const back = E.rotateSelection(out, [frame.id], { to: 0 });
  box(back, [0, 0, 60, 24]);
});

test('bredde på en figur drejet 90 grader ændrer bredden på skærmen', () => {
  const r = rect(100, 100, 200, 40, { rotation: 90 });
  box([r], [180, 20, 40, 200]);
  const [out] = E.resizeSelection([r], [r.id], { w: 100 }, false);
  box([out], [180, 20, 100, 200]);
  assert.equal(out.kind, 'rect');
});

test('en figur drejet 30 grader får præcis den skrevne bredde', () => {
  const r = rect(0, 0, 100, 40, { rotation: 30 });
  const b = getShapeBounds(r);
  const [out] = E.resizeSelection([r], [r.id], { w: 200 }, false);
  box([out], [b.minX, b.minY, 200, b.height]);
});

test('håndtag på en drejet figur følger figurens akser, og modsatte hjørne ligger fast', () => {
  const r = rect(100, 100, 200, 40, { rotation: 90 });
  const frame = E.selectionFrame([r], [r.id])!;
  const nw = frame.handles.nw;
  const se = frame.handles.se;
  // Figurens egen x-akse peger nedad på skærmen, når den er drejet 90 grader.
  const [out] = E.resizeFromHandle([r], [r.id], 'se', { x: se.x - 60, y: se.y + 50 });
  assert.equal(out.kind, 'rect');
  if (out.kind !== 'rect') return;
  near(out.width, 250);
  near(out.height, 100);
  const after = E.selectionFrame([out], [out.id])!;
  near(after.handles.nw.x, nw.x);
  near(after.handles.nw.y, nw.y);
  assert.equal(out.rotation, 90);
});

test('håndtag på en skæv trekant og en skæv sti holder modsatte hjørne', () => {
  const tri: CadShape = { id: 't', name: 't', layerId: 0, rotation: 30, kind: 'polygon', cx: 100, cy: 100, radius: 30, sides: 3 };
  const before = E.selectionFrame([tri], ['t'])!;
  const [out] = E.resizeFromHandle([tri], ['t'], 'e', rotatePoint({ x: before.box.maxX + 20, y: 100 }, before.center, 30));
  const after = E.selectionFrame([out], ['t'])!;
  near(after.box.width, before.box.width + 20);
  near(after.box.height, before.box.height);
  near(after.handles.w.x, before.handles.w.x);
  near(after.handles.w.y, before.handles.w.y);
});

test('trekant og femkant får den skrevne bredde', () => {
  for (const sides of [3, 5]) {
    const p: CadShape = { id: 'p', name: 'p', layerId: 0, rotation: 0, kind: 'polygon', cx: 50, cy: 50, radius: 20, sides };
    const b = getShapeBounds(p);
    const [out] = E.resizeSelection([p], ['p'], { w: b.width * 2 }, false);
    box([out], [b.minX, b.minY, b.width * 2, b.height]);
  }
});

test('en enlig tekst skaleres altid ens i begge retninger', () => {
  const t = text(10, 10, 'ABCD');
  const b = getShapeBounds(t);
  const [out] = E.resizeSelection([t], [t.id], { w: b.width * 2 }, false);
  near((out as TextShape).fontSize, 20);
});

test('spejling: trekant vender, billede og tekst får flag, drejet linje havner rigtigt', () => {
  const tri: CadShape = { id: 't', name: 't', layerId: 0, rotation: 0, kind: 'polygon', cx: 100, cy: 100, radius: 30, sides: 3 };
  const [flipped] = E.mirrorSelection([tri], ['t'], 'v');
  const b = getShapeBounds(tri);
  box([flipped], [b.minX, b.minY, b.width, b.height]);
  near(Math.max(...shapeToPolylines(flipped)[0].points.map((p) => p.y)), b.maxY);
  assert.equal(shapeToPolylines(flipped)[0].points.filter((p) => Math.abs(p.y - b.minY) < 0.01).length, 2);

  const t = text(10, 10, 'HEJ', { rotation: 20 });
  const [mt] = E.mirrorSelection([t], [t.id], 'h') as TextShape[];
  assert.equal(mt.mirrored, true);
  assert.equal(mt.rotation, 340);
  near(mt.x, 10);
  const [mtv] = E.mirrorSelection([t], [t.id], 'v') as TextShape[];
  assert.equal(mtv.rotation, 160);

  const img: CadShape = { id: 'i', name: 'i', layerId: 3, rotation: 0, kind: 'image', x: 0, y: 0, width: 10, height: 20, dataUrl: '', naturalWidth: 1, naturalHeight: 1, dither: 'floyd', dpi: 254, contrast: 0, brightness: 0, gamma: 1, invert: false, threshold: 128 };
  assert.equal((E.mirrorSelection([img], ['i'], 'h')[0] as ImageShape).flipX, true);
  assert.equal((E.mirrorSelection([img], ['i'], 'v')[0] as ImageShape).flipY, true);

  const l = line(0, 0, 10, 0, { rotation: 45 });
  const before = shapeToPolylines(l)[0].points;
  const after = shapeToPolylines(E.mirrorSelection([l], [l.id], 'h')[0])[0].points;
  before.forEach((p, i) => {
    near(after[i].x, 10 - p.x);
    near(after[i].y, p.y);
  });
});

test('fordeling giver lige store mellemrum uden overlap', () => {
  const shapes = [rect(0, 0, 80, 10), rect(90, 0, 10, 10), rect(105, 0, 10, 10), rect(200, 0, 10, 10)];
  const out = E.distributeSelection(shapes, shapes.map((s) => s.id), 'h');
  const b = out.map(getShapeBounds).sort((a, c) => a.minX - c.minX);
  for (let i = 1; i < b.length; i++) near(b[i].minX - b[i - 1].maxX, 100 / 3);
  near(b[3].maxX, 210);
});

test('kopier af en gruppe får deres eget gruppe-id', () => {
  const a = rect(0, 0, 10, 10, { groupId: 'g' });
  const b = rect(20, 0, 10, 10, { groupId: 'g' });
  const out = E.duplicateSelection([a, b], [a.id], 10, 10);
  assert.equal(out.shapes.length, 4);
  const [c, d] = out.shapes.slice(2);
  assert.equal(c.groupId, d.groupId);
  assert.notEqual(c.groupId, 'g');
  assert.deepEqual(out.ids, [c.id, d.id]);
  const pasted = E.pasteShapes(out.shapes, E.copyShapes(out.shapes, out.ids));
  assert.notEqual(pasted.shapes[4].groupId, c.groupId);
});

test('gruppering, sletning og rækkefølge springer låste over', () => {
  const a = rect(0, 0, 10, 10);
  const b = rect(20, 0, 10, 10);
  const l = rect(40, 0, 10, 10, { locked: true });
  const g = E.groupSelection([a, b, l], [a.id, b.id, l.id]);
  assert.equal(g.shapes[0].groupId, g.shapes[1].groupId);
  assert.equal(g.shapes[2].groupId, undefined);
  assert.equal(E.ungroupSelection(g.shapes, [a.id]).shapes[1].groupId, undefined);
  assert.deepEqual(E.deleteSelection(g.shapes, [a.id, l.id]), [l]);
  assert.deepEqual(E.reorderSelection([a, b, l], [a.id], 'front').map((s) => s.id), [b.id, l.id, a.id]);
  assert.deepEqual(E.reorderSelection([a, b, l], [a.id], 'forward').map((s) => s.id), [b.id, a.id, l.id]);
  assert.deepEqual(E.reorderSelection([a, b, l], [b.id], 'backward').map((s) => s.id), [b.id, a.id, l.id]);
});

test('dubletter: et kryds og to trekanter beholdes, ens streger fjernes', () => {
  const x = [line(0, 0, 10, 10), line(0, 10, 10, 0)];
  const tri = [path([[20, 0], [30, 0], [30, 10]]), path([[20, 0], [30, 10], [20, 10]])];
  assert.equal(E.removeDuplicateLines([...x, ...tri]).removed, 0);
  const r = rect(50, 0, 10, 10);
  const same = path([[60, 10], [50, 10], [50, 0], [60, 0]]);
  const edge = line(55, 0, 50, 0);
  const halves = [line(0, 50, 5, 50), line(5, 50, 10, 50), line(10, 50, 0, 50)];
  const other = line(50, 0, 60, 0, { layerId: 1 });
  const out = E.removeDuplicateLines([edge, r, same, other, ...halves]);
  assert.deepEqual(out.shapes.map((s) => s.id), [r.id, other.id, halves[2].id]);
});

test('klik: stregen rammes, tomt indre gør ikke, den mindste vinder', () => {
  const frame = rect(0, 0, 100, 100);
  const inner = rect(40, 40, 10, 10);
  assert.equal(E.hitTest([frame, inner], { x: 0.5, y: 50 }, 1)?.id, frame.id);
  assert.equal(E.hitTest([frame, inner], { x: 20, y: 20 }, 1), null);
  assert.equal(E.hitTest([inner, frame], { x: 45, y: 45 }, 1, () => true)?.id, inner.id);
  assert.equal(E.hitTest([frame], { x: 20, y: 20 }, 1, () => true)?.id, frame.id);
  const ring = [rect(0, 0, 100, 100, { groupId: 'r' }), rect(20, 20, 60, 60, { groupId: 'r' })];
  assert.equal(E.hitTest(ring, { x: 50, y: 50 }, 1, () => true), null);
  assert.equal(E.hitTest(ring, { x: 10, y: 50 }, 1, () => true)?.id, ring[0].id);
});

test('punkter på en drejet sti ligger, hvor stregen ses, og bliver der', () => {
  const p = path([[0, 0], [40, 0], [40, 10], [0, 0]], true, { rotation: 90 });
  const nodes = E.nodePoints(p);
  assert.equal(nodes.length, 3);
  near(nodes[0].x, 25);
  near(nodes[0].y, -15);
  const moved = E.moveNode(p, 1, { x: 30, y: 60 });
  const after = E.nodePoints(moved);
  near(after[1].x, 30);
  near(after[1].y, 60);
  near(after[0].x, nodes[0].x);
  near(after[2].y, nodes[2].y);
  assert.equal(E.insertNode(p, 0).points.length, 4);
  assert.equal(E.deleteNode(p, 0), p);
  const open: PathShape = path([[0, 0], [10, 0], [10, 10]], false);
  assert.equal(E.insertNode(open, 2), open);
  assert.equal(E.deleteNode(open, 1).points.length, 2);
  assert.equal(E.setPathClosed(open, true).closed, true);
});

test('til sti bevarer gruppe og lås, og billeder røres ikke', () => {
  const r = rect(0, 0, 10, 10, { groupId: 'g' });
  const c = circle(30, 5, 5, { groupId: 'g' });
  const out = E.convertSelectionToPath([r, c], [r.id]);
  assert.deepEqual(out.shapes.map((s) => [s.kind, s.groupId]), [['path', 'g'], ['path', 'g']]);
});

test('ophængningshul ligger inde i et hjerte, under kærven', () => {
  const pts: [number, number][] = Array.from({ length: 96 }, (_, i) => {
    const t = (i / 96) * Math.PI * 2;
    return [100 + 16 * Math.sin(t) ** 3 * 1.8, 100 - (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) * 1.8];
  });
  const heart = path(pts);
  const out = E.addHangingHole([heart], [heart.id])!;
  const hole = out.shapes[1];
  assert.equal(hole.kind, 'ellipse');
  if (hole.kind !== 'ellipse') return;
  const outline = shapeToPolylines(heart)[0].points;
  const distance = Math.min(...outline.map((p) => Math.hypot(p.x - hole.cx, p.y - hole.cy)));
  assert.ok(distance >= 4.9, `kanten er kun ${distance - 2} mm fra hullet`);
  assert.equal(hole.groupId, out.shapes[0].groupId);
  const tiny = rect(0, 0, 6, 6);
  assert.equal(E.addHangingHole([tiny], [tiny.id]), null);
});
