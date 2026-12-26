import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stickAt } from '../src/touch.js';

test('the stick rests in the middle, grows with the thumb and never passes full speed', () => {
  assert.deepEqual(stickAt(3, -3), { x: 0, y: 0 });
  assert.deepEqual(stickAt(22, 0), { x: 0.5, y: 0 });
  assert.deepEqual(stickAt(-400, 0), { x: -1, y: 0 });
  const { x, y } = stickAt(300, 400);
  assert.ok(Math.abs(Math.hypot(x, y) - 1) < 1e-9 && Math.abs(x / y - 0.75) < 1e-9);
});
