import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { commuteTimes, loadFlats, quickSearch, storeFlats } from '../public/api.js';

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; delete globalThis.localStorage; });
const pts = (n) => Array.from({ length: n }, (_, i) => ({ lat: 12.9 + i / 10000, lng: 77.6 }));

test('commutes go out in batches of 90 and keep their order', async () => {
  const sizes = [];
  globalThis.fetch = async (u) => { const n = +new URL(u).searchParams.get('destinations'); sizes.push(n); return Response.json({ durations: Array.from({ length: n + 1 }, (_, i) => [i === 1 ? null : (sizes.length * 1000 + i) * 60]) }); };
  const r = await commuteTimes(pts(200), { lat: 12.93, lng: 77.69 });
  assert.deepEqual(sizes, [90, 90, 20]); assert.equal(r.length, 200);
  assert.equal(r[0], 1000); assert.equal(r[1], null); assert.equal(r[180], 3000);
});
test('a routing failure is reported', async () => {
  globalThis.fetch = async () => new Response('', { status: 429 });
  await assert.rejects(commuteTimes(pts(1), pts(1)[0]), /routing service refused/);
});
test('quick search failures are quiet and pause further calls', async () => {
  let n = 0; globalThis.fetch = async () => { n++; throw new Error('down'); };
  assert.deepEqual(await quickSearch('abc'), []); assert.deepEqual(await quickSearch('abcd'), []); assert.equal(n, 1);
});
test('hosted flats live in the browser and survive bad data', async () => {
  const m = new Map(); globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  assert.deepEqual(await loadFlats(), []);
  await storeFlats([{ id: 'a' }]); assert.deepEqual(await loadFlats(), [{ id: 'a' }]);
  m.set('ff-flats', '{oops'); assert.deepEqual(await loadFlats(), []);
});
