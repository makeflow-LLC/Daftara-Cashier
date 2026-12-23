import test from 'node:test';
import assert from 'node:assert/strict';
import { lighten } from '../src/ui/watermark.js';

const image = (bg, mark) => { const d = new Uint8ClampedArray(8 * 8 * 4); for (let i = 0; i < 64; i += 1) d.set(i === 27 ? mark : bg, i * 4); return d; };

test('watermark: a plain background becomes transparent and the mark stays, lighter', () => {
  const d = image([255, 255, 255, 255], [200, 0, 0, 255]);
  assert.equal(lighten(d, 8, 8), true);
  assert.equal(d[3], 0);
  assert.deepEqual([...d.slice(27 * 4, 28 * 4)], [241, 191, 191, 255]);
});

test('watermark: a logo that is already transparent keeps its own shape', () => {
  const d = image([0, 0, 0, 0], [0, 0, 0, 255]);
  assert.equal(lighten(d, 8, 8), false);
  assert.equal(d[3], 0);
  assert.equal(d[27 * 4 + 3], 255);
});
