// Collects everything the hosted site needs into dist/. Private files such as my-flats.json are never copied.
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url)), dist = root + 'dist/';
await rm(dist, { recursive: true, force: true });
await cp(root + 'public', dist, { recursive: true });
await mkdir(dist + 'vendor'); await mkdir(dist + 'data');
for (const f of ['maplibre-gl.mjs', 'maplibre-gl-shared.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']) await cp(`${root}node_modules/maplibre-gl/dist/${f}`, dist + 'vendor/' + f);
await cp(root + 'node_modules/maplibre-gl/LICENSE.txt', dist + 'vendor/LICENSE.txt');
for (const f of ['areas.json', 'bangalore.json', 'bangalore-shapes.geojson', 'pois.json', 'names.json']) await cp(root + 'data/' + f, dist + 'data/' + f);
console.log('Built dist/');
