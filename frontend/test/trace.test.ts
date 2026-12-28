import assert from 'node:assert/strict';
import test from 'node:test';
import { contourArea, traceBitmap, tracedShapes, traceSize } from '../src/trace';

const image = (w: number, h: number, dark: (x: number, y: number) => boolean) => {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = dark(x + 0.5, y + 0.5) ? 0 : 255;
  return { data, width: w, height: h };
};
const opts = { threshold: 128, invert: false, smoothness: 0.1 };
const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} skulle være ${b}`);
const span = (pts: { x: number; y: number }[]) => {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

test('en ring giver to konturer: yderkant og hul', () => {
  const buf = image(400, 400, (x, y) => { const r = Math.hypot(x - 200, y - 200); return r < 150 && r > 80; });
  const c = traceBitmap(buf, { x: 10, y: 20, width: 100, height: 100 }, opts);
  assert.equal(c.length, 2);
  const [outer, inner] = c.sort((a, b) => Math.abs(contourArea(b)) - Math.abs(contourArea(a)));
  assert.ok(contourArea(outer) > 0 && contourArea(inner) < 0);
  for (const p of outer) near(Math.hypot(p.x - 60, p.y - 70), 37.5, 0.25);
  for (const p of inner) near(Math.hypot(p.x - 60, p.y - 70), 20, 0.25);
  const shapes = tracedShapes(c, 1, 'ring');
  assert.ok(shapes[0].groupId && shapes[0].groupId === shapes[1].groupId);
});

test('motiv i hjørnet og helt sort billede lukkes langs kanten; hjørner bevares', () => {
  const corner = traceBitmap(image(200, 200, (x, y) => x < 80 && y < 60), { x: 0, y: 0, width: 200, height: 200 }, opts);
  assert.equal(corner.length, 1);
  assert.equal(corner[0].length, 4, JSON.stringify(corner[0]));
  span(corner[0]).forEach((v, i) => near(v, [0, 0, 80, 60][i], 0.6));
  near(Math.abs(contourArea(corner[0])), 4800, 60);
  const full = traceBitmap(image(100, 50, () => true), { x: 0, y: 0, width: 100, height: 50 }, opts);
  assert.equal(full.length, 1);
  near(Math.abs(contourArea(full[0])), 5000, 20);
});

test('tynde streger overlever ved fuld opløsning, støv fjernes', () => {
  const buf = image(2000, 2000, (x, y) => (x > 100 && x < 102 && y > 100 && y < 1900) || (x > 500 && x < 502 && y > 500 && y < 502));
  const c = traceBitmap(buf, { x: 0, y: 0, width: 200, height: 200 }, opts);
  assert.equal(c.length, 1);
  near(span(c[0])[3] - span(c[0])[1], 180, 0.3);
  assert.deepEqual(traceSize(8000, 4000), { width: 3000, height: 1500 });
});
