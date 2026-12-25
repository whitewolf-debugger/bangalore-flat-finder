import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server.js';

let srv, base, dir;
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'blr-'));
  srv = createServer({ flatsFile: path.join(dir, 'f.json') }).listen(0, '127.0.0.1');
  await new Promise(r => srv.once('listening', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { srv.close(); srv.closeAllConnections(); await rm(dir, { recursive: true }); });
const raw = (p, headers = {}) => new Promise((ok, no) => http.get(base + p, { headers }, r => { r.resume(); ok(r.statusCode); }).on('error', no));

test('serves page, library and data', async () => {
  for (const p of ['/', '/vendor/maplibre-gl.mjs', '/data/areas.json']) assert.equal((await fetch(base + p)).status, 200, p);
});
test('refuses path escapes, foreign hosts and foreign pages', async () => {
  assert.equal(await raw('/..%2fserver.js'), 404); assert.equal(await raw('/data/..%2f..%2fpackage.json'), 404);
  assert.equal(await raw('/', { Host: 'evil.example' }), 403); assert.equal(await raw('/api/flats', { Origin: 'http://evil.example' }), 403);
});
test('flats round-trip and bad data is rejected', async () => {
  const put = b => fetch(base + '/api/flats', { method: 'PUT', body: b });
  assert.deepEqual(await (await fetch(base + '/api/flats')).json(), []);
  assert.equal((await put(JSON.stringify([{ id: 'a', lat: 12.9, lng: 77.6 }]))).status, 200);
  assert.equal((await put('[{"id":"b"}]')).status, 400); assert.equal((await put('nope')).status, 400);
  assert.equal((await (await fetch(base + '/api/flats')).json())[0].id, 'a');
});
