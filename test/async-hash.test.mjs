import test from 'node:test';
import assert from 'node:assert/strict';
import { asyncSha256, mapLimit } from '../src/lib/async-hash.mjs';

test('async SHA-256 matches the standard empty and UTF-8 test vectors', async () => {
  assert.equal(await asyncSha256(new Uint8Array()), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(await asyncSha256(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('async SHA-256 respects typed-array byte offsets', async () => {
  const backing = new TextEncoder().encode('xabcx');
  assert.equal(await asyncSha256(backing.subarray(1, 4)), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('bounded mapper enforces concurrency and preserves input order', async () => {
  let active = 0;
  let peak = 0;
  const values = await mapLimit([40, 10, 30, 20, 50], 2, async (value, index) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return { value, index };
  });
  assert.equal(peak, 2);
  assert.deepEqual(values, [40, 10, 30, 20, 50].map((value, index) => ({ value, index })));
});

test('bounded mapper handles empty input and rejects unsafe arguments', async () => {
  assert.deepEqual(await mapLimit([], 4, async value => value), []);
  await assert.rejects(() => mapLimit([], 0, async value => value), RangeError);
  await assert.rejects(() => mapLimit([], 33, async value => value), RangeError);
  await assert.rejects(() => mapLimit('not-an-array', 1, async value => value), TypeError);
  await assert.rejects(() => asyncSha256('not-bytes'), TypeError);
});
