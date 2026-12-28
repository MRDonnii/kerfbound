import assert from 'node:assert/strict';
import test from 'node:test';
import { getShapeBounds } from '../src/geometry';

test('et rektangel har de mål, det er tegnet med', () => {
  const b = getShapeBounds({ id: 'a', name: 'a', layerId: 0, kind: 'rect', rotation: 0, x: 10, y: 20, width: 30, height: 40, cornerRadius: 0 });
  assert.deepEqual([b.minX, b.minY, b.width, b.height], [10, 20, 30, 40]);
});
