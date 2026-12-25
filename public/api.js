// Place search, driving times and saved flats. Runs in the browser, so the map works on any static host.
const BBOX = [77.42, 12.78, 77.86, 13.22]; // west, south, east, north
/** On your own computer flats are saved by server.js; on the hosted site they stay in this browser. */
export const LOCAL = ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname);
const FLATS_KEY = 'ff-flats';

async function getJson(url, service) {
  let r;
  try { r = await fetch(url, { signal: AbortSignal.timeout(20_000) }); }
  catch { throw new Error(`${service} is not reachable right now. Try again in a minute.`); }
  if (!r.ok) throw new Error(`${service} refused the request (${r.status}). Try again in a minute.`);
  return r.json();
}
export const loadData = (name) => getJson('data/' + name, 'The map data');

let photonPause = 0;
/** Search-as-you-type. Failures are quiet, because the built-in index already answered. */
export async function quickSearch(q) {
  if (Date.now() < photonPause) return [];
  let j;
  try { j = await getJson('https://photon.komoot.io/api/?' + new URLSearchParams({ q: q.slice(0, 120), limit: 8, bbox: BBOX.join(), lat: 12.97, lon: 77.6, lang: 'en' }), 'Place search'); }
  catch { photonPause = Date.now() + 10 * 60_000; return []; }
  return j.features.map(({ properties: p, geometry: g }) => ({
    name: p.name ?? [p.housenumber, p.street].filter(Boolean).join(' '),
    detail: [...new Set([p.street, p.locality, p.district, p.city])].filter((x) => x && x !== p.name).slice(0, 3).join(', '),
    kind: (p.osm_value ?? '').replaceAll('_', ' '), lng: g.coordinates[0], lat: g.coordinates[1],
  })).filter((x) => x.name);
}

let nextSearch = 0;
/** Nominatim: only on an explicit click, and at most one request a second, as its rules ask. */
export async function fullSearch(q) {
  const wait = Math.max(0, nextSearch - Date.now());
  nextSearch = Date.now() + wait + 1100;
  await new Promise((r) => setTimeout(r, wait));
  const [w, s, e, n] = BBOX;
  const j = await getJson('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q: q.slice(0, 120), format: 'jsonv2', limit: 8, bounded: 1, viewbox: [w, n, e, s].join(), 'accept-language': 'en' }), 'Place search');
  return j.map((f) => ({ name: f.name || f.display_name.split(',')[0], detail: f.display_name.split(', ').slice(1, 4).join(', '), kind: (f.type ?? '').replaceAll('_', ' '), lng: +f.lon, lat: +f.lat }));
}

const OSRM = 'https://router.project-osrm.org', at = (p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`;
/** Empty-road minutes from each point to one place; null where there is no road. */
export async function commuteTimes(from, to) {
  const out = [];
  for (let i = 0; i < from.length; i += 90) { // one batch at a time: this is a shared free service
    const batch = from.slice(i, i + 90);
    const j = await getJson(`${OSRM}/table/v1/driving/${[...batch, to].map(at).join(';')}?destinations=${batch.length}`, 'The routing service');
    batch.forEach((_, k) => { const s = j.durations[k][0]; out.push(s == null ? null : s / 60); });
  }
  return out;
}
export async function drivingRoute(from, to) {
  const j = await getJson(`${OSRM}/route/v1/driving/${at(from)};${at(to)}?overview=full&geometries=geojson`, 'The routing service');
  if (!j.routes?.[0]) throw new Error('No road route found');
  return { min: j.routes[0].duration / 60, km: j.routes[0].distance / 1000, geometry: j.routes[0].geometry };
}

export async function loadFlats() {
  if (LOCAL) return getJson('api/flats', 'The local server');
  try { const f = JSON.parse(localStorage.getItem(FLATS_KEY)); return Array.isArray(f) ? f : []; } catch { return []; }
}
export async function storeFlats(flats) {
  if (!LOCAL) { localStorage.setItem(FLATS_KEY, JSON.stringify(flats)); return; }
  const r = await fetch('api/flats', { method: 'PUT', body: JSON.stringify(flats) }).catch(() => { throw new Error('The local server is not running. Start it with "npm start".'); });
  if (!r.ok) throw new Error((await r.json()).error);
}
