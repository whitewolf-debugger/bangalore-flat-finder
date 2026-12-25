// Builds the Bengaluru data files: every mapped housing society, rents, amenities and offices.
// Sources: RentWise rent index (CC BY 4.0), bengaluru.rent published medians
// (reuse with a link), OpenStreetMap via Overpass and Nominatim (ODbL).
import { writeFile, readFile, rename, mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { categoryOf, parseCsv, parseCommunity, normName, haversine, slugify } from '../lib/parse.js';

const DATA = fileURLToPath(new URL('../data/', import.meta.url));
const BBOX = [12.78, 77.42, 13.22, 77.86]; // south, west, north, east
const UA = { 'User-Agent': 'blr-rent-map/1.0' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, opts = {}, tries = 2) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { ...UA, ...opts.headers }, signal: AbortSignal.timeout(45_000) });
      if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`);
      return await r.text();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(1500);
    }
  }
}
/** Largest outer ring of a way or multipolygon as [lng, lat] pairs; null if it isn't closed. */
function ringOf(e) {
  const rings = (e.type === 'way' ? [e.geometry] : e.members.filter(m => m.role === 'outer').map(m => m.geometry))
    .map(g => (g ?? []).map(p => [+p.lon.toFixed(5), +p.lat.toFixed(5)])).filter(r => r.length > 3 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]);
  return rings.sort((a, b) => b.length - a.length)[0] ?? null;
}
// Amenities change slowly and the public servers are shared, so keep them a week (--all refetches).
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
let queue = Promise.resolve(); // one query at a time, or the servers turn us away
const overpass = (...args) => (queue = queue.then(() => fetchOsm(...args)));
async function fetchOsm(name, q, geom = false) {
  const file = `${DATA}cache-${name}.json`;
  const age = await stat(file).then(s => Date.now() - s.mtimeMs, () => Infinity);
  if (age < 7 * 864e5 && !process.argv.includes('--all')) return JSON.parse(await readFile(file, 'utf8'));
  let err;
  for (const [i, url] of [...SERVERS, ...SERVERS].entries()) try {
    if (i === SERVERS.length) await sleep(20_000);
    const j = JSON.parse(await get(url, { method: 'POST',
      body: new URLSearchParams({ data: `[out:json][timeout:40][bbox:${BBOX}];(${q});out ${geom ? 'geom qt' : 'center tags'};` }) }, 1));
    if (j.remark) throw new Error('partial result: ' + j.remark);
    const out = geom ? j.elements.map(e => ({ id: e.type[0] + e.id, tags: e.tags ?? {}, ring: ringOf(e) })).filter(e => e.ring) : j.elements.map(e => ({ tags: e.tags ?? {}, lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon })).filter(e => e.lat);
    // A sudden drop means the server answered with only part of the city.
    const before = age < Infinity ? JSON.parse(await readFile(file, 'utf8')).length : 0;
    if (out.length < before * 0.8) throw new Error(`only ${out.length} of about ${before} ${name}`);
    await writeFile(file, JSON.stringify(out));
    return out;
  } catch (e) { err = e; }
  if (age < Infinity) { console.warn(`! OpenStreetMap servers are busy (${err.message}); using the older copy`); return JSON.parse(await readFile(file, 'utf8')); }
  throw err;
}
const save = async (name, obj) => {
  await writeFile(DATA + name + '.tmp', JSON.stringify(obj));
  await rename(DATA + name + '.tmp', DATA + name);
};

const POI_Q = `
nwr[amenity~"^(hospital|clinic|doctors|pharmacy|restaurant|cafe|fast_food|bank|atm|school|kindergarten|college|university|fuel|police|marketplace|bus_station|place_of_worship|cinema|charging_station)$"];
nwr[shop~"^(supermarket|convenience|greengrocer|mall|department_store|laundry|dry_cleaning|general|chemist)$"];
nwr[leisure~"^(park|fitness_centre|sports_centre|playground)$"];
nwr[railway=station];node[highway=bus_stop];
node[place~"^(suburb|neighbourhood|quarter|village|town|locality)$"];`;
const WORK_Q = `nwr[office][name];nwr[landuse~"^(commercial|industrial)$"][name];nwr[building~"^(office|commercial)$"][name];`;
const SHAPE_Q = `way[building=apartments];relation[building=apartments];way[landuse=residential][name];relation[landuse=residential][name];`;
const SPORT_Q = `nwr[leisure~"^(swimming_pool|pitch|playground|fitness_centre|sports_centre|garden)$"];nwr[amenity=community_centre];nwr[building=clubhouse];nwr[club];`;

await mkdir(DATA, { recursive: true });
console.log('Downloading rents, amenities and apartment complexes…');
const [csv, community, raw, shapesRaw, workRaw, sportRaw] = await Promise.all([
  get('https://rentwise.devshipit.com/data/rent-index.csv'),
  get('https://bengaluru.rent/llms.txt'),
  overpass('amenities', POI_Q),
  overpass('outlines', SHAPE_Q, true),
  overpass('workplaces', WORK_Q),
  overpass('sports', SPORT_Q),
]);

// --- amenities
const pois = [], places = [];
for (const e of raw) {
  if (e.tags.place) places.push({ name: e.tags['name:en'] || e.tags.name || '', kind: e.tags.place, lat: e.lat, lng: e.lng });
  const cat = categoryOf(e.tags);
  if (cat) pois.push([cat, e.tags['name:en'] || e.tags.name || '', +e.lat.toFixed(5), +e.lng.toFixed(5)]);
}
if (pois.length < 10_000) throw new Error(`Only ${pois.length} amenities came back; keeping the old data`);

// --- areas
const areas = new Map();
const area = name => {
  const key = normName(name);
  if (!areas.has(key)) areas.set(key, { name, slug: slugify(name), asking: {}, paid: {} });
  return areas.get(key);
};
const rows = parseCsv(csv);
if (rows.length < 20) throw new Error('Rent index looks empty; keeping the old data');
for (const r of rows) {
  const v = { median: +r.median_rent_inr, p25: +r.p25, p75: +r.p75, n: +r.listings };
  const slot = area(r.area).asking, k = r.bhk.replace('BHK', '');
  if (!slot[k] || slot[k].n < v.n) slot[k] = v; // spelling variants: keep the better-sampled one
}
const com = parseCommunity(community);
if (com.areas.length < 10) console.warn('! bengaluru.rent format changed: tenant-paid medians may be missing');
for (const r of com.areas) area(r.area).paid[r.bhk] = { median: r.median, ...(r.n && { n: r.n }) };

const inBox = p => p.lat > BBOX[0] && p.lat < BBOX[2] && p.lng > BBOX[1] && p.lng < BBOX[3];
const rank = { suburb: 0, town: 1, quarter: 2, neighbourhood: 3, village: 4, locality: 5 };
// Places don't move, so each lookup is remembered. A failed lookup stops the refresh
// rather than quietly dropping an area from the map.
const geoFile = DATA + 'cache-locations.json';
const geo = JSON.parse(await readFile(geoFile, 'utf8').catch(() => '{}'));
const locate = async q => {
  if (geo[q]) return geo[q];
  // Nominatim allows small batches at one request a second.
  await sleep(1100);
  const j = JSON.parse(await get('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({
    q: `${q}, Bengaluru`, format: 'jsonv2', limit: 5, bounded: 1, viewbox: [BBOX[1], BBOX[2], BBOX[3], BBOX[0]].join(','), 'accept-language': 'en' })));
  return (geo[q] = j.map(f => ({ name: f.name || '', key: f.category, lat: +f.lat, lng: +f.lon })).filter(inBox));
};
// Names OpenStreetMap resolves to the wrong spot. null = ambiguous, leave off the map.
const FIXED = { sarjapurroad: { lat: 12.9115, lng: 77.678 }, munnekollal: { lat: 12.9481, lng: 77.709 }, bhovipalya: null };
const pool = async (items, fn) => { // one at a time: the geocoder throttles bursts
  for (const x of items) await fn(x);
};
const located = [], lost = [];
await pool(areas.values(), async a => {
  const key = normName(a.name);
  const hit = key in FIXED ? FIXED[key] : places.filter(p => normName(p.name) === normName(a.name)).sort((x, y) => rank[x.kind] - rank[y.kind])[0]
    ?? (await locate(a.name)).find(p => normName(p.name) === normName(a.name) || p.key === 'place');
  if (hit) located.push({ ...a, lat: hit.lat, lng: hit.lng }); else lost.push(a.name);
});
located.sort((x, y) => x.name.localeCompare(y.name));

// --- societies: named boundaries, plus named apartment buildings outside any boundary
const at = (lng, lat) => ({ lng, lat });
const centre = r => { let a = 0, x = 0, y = 0; for (let i = 0; i < r.length - 1; i++) { const c = (r[i][0] - r[0][0]) * (r[i + 1][1] - r[0][1]) - (r[i + 1][0] - r[0][0]) * (r[i][1] - r[0][1]); a += c; x += c * (r[i][0] + r[i + 1][0] - 2 * r[0][0]); y += c * (r[i][1] + r[i + 1][1] - 2 * r[0][1]); }
  return a ? at(r[0][0] + x / (3 * a), r[0][1] + y / (3 * a)) : at(...r[0]); };
const sizeM2 = r => { let a = 0; for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return Math.abs(a / 2) * 108400 * 110600; };
const inside = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p.lat) !== (r[j][1] > p.lat) && p.lng < (r[j][0] - r[i][0]) * (p.lat - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
function gridOf(items) {
  const cells = new Map(), k = (x, y) => x * 1e5 + y, X = v => Math.floor(v * 100);
  for (const i of items) { const key = k(X(i.lng), X(i.lat)); cells.has(key) ? cells.get(key).push(i) : cells.set(key, [i]); }
  return (p, r = 1) => { const out = []; for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) out.push(...(cells.get(k(X(p.lng) + dx, X(p.lat) + dy)) ?? [])); return out; };
}
const shapes = shapesRaw.map(e => ({ ...e, name: (e.tags['name:en'] || e.tags.name || '').trim(), ...centre(e.ring) }));
const buildings = shapes.filter(e => e.tags.building === 'apartments');
const nearBld = gridOf(buildings), nearSport = gridOf(sportRaw);
const BLOCK = /^((block|tower|wing|phase|building|bldg|apartments?|flats?)[\s-]*)?[-\w]{0,3}$/i;
const NOT_SOCIETY = /\b(layout|nagara?|stage|colony|extension|slum|village|sector|quarters|hostel|paying guest|pg|road|cross|barracks|township layout)\b/i;
const STAFF = /\b(quarters|police|rghcl|isro housing|barracks|hostel)\b/i; // not open to renters
const societies = [], claimed = new Set();
const bounds = shapes.filter(e => e.tags.landuse === 'residential' && !BLOCK.test(e.name)).map(e => ({ ...e, m2: sizeM2(e.ring) })).sort((a, b) => a.m2 - b.m2);
for (const b of bounds) {
  const own = nearBld(b, 2).filter(x => !claimed.has(x.id) && inside(x, b.ring)), tag = b.tags.residential ?? '';
  const flats = /apartment|condominium/.test(tag) || own.length > 0;
  const villas = /single_family/.test(tag) || /\b(villas?|row houses?)\b/i.test(b.name);
  if (b.m2 > 900_000 || STAFF.test(b.name) || (NOT_SOCIETY.test(b.name) && !/apartment/.test(tag)) || (b.m2 > 250_000 && !/apartment/.test(tag) && !own.length) || (!flats && !villas && !/gated/.test(tag))) continue;
  own.forEach(x => claimed.add(x.id));
  societies.push({ ...b, kind: villas && !own.length ? 'villa' : 'apartment', own, ring: b.ring });
}
for (const x of buildings) {
  if (claimed.has(x.id) || !x.name || BLOCK.test(x.name) || STAFF.test(x.name) || /\b(pg|paying guest)\b/i.test(x.name)) continue;
  const twin = societies.find(s => !s.ringIsSite && s.single && normName(s.name) === normName(x.name) && haversine(s, x) < 400);
  if (twin) { twin.own.push(x); continue; }
  societies.push({ ...x, single: true, kind: 'apartment', own: [x], ring: null });
}

// --- what each society has and what is around it
const SPORT = { tennis: 'Tennis court', basketball: 'Basketball court', badminton: 'Badminton court', cricket: 'Cricket pitch', cricket_nets: 'Cricket nets', volleyball: 'Volleyball court', soccer: 'Football pitch', futsal: 'Football pitch', table_tennis: 'Table tennis', squash: 'Squash court', skateboard: 'Skating rink' };
const LEISURE = { swimming_pool: 'Swimming pool', playground: 'Kids play area', fitness_centre: 'Gym', sports_centre: 'Sports centre', garden: 'Garden' };
const amenityOf = t => LEISURE[t.leisure] ?? (t.leisure === 'pitch' ? SPORT[t.sport?.split(';')[0]] : t.club || t.building === 'clubhouse' || t.amenity === 'community_centre' ? 'Clubhouse' : null);
const NEAR = { metro: 1500, bus: 500, grocery: 700, pharmacy: 1000, hospital: 2000, park: 700, school: 1500, food: 700, gym: 1500, mall: 3000 };
const nearPoi = gridOf(pois.filter(p => NEAR[p[0]]).map(([cat, name, lat, lng]) => ({ cat, name, lat, lng })));
const metroStops = pois.filter(p => p[0] === 'metro').map(([, name, lat, lng]) => ({ name, lat, lng }));
const localities = places.filter(p => p.name && ['suburb', 'neighbourhood', 'quarter', 'town', 'village'].includes(p.kind));
const nearPlace = gridOf(localities);
const closest = (list, p) => list.reduce((b, x) => { const m = haversine(x, p); return m < b.m ? { x, m } : b; }, { m: Infinity });
const doc = [], features = [];
for (const s of societies) {
  const near = {};
  for (const q of nearPoi(s, 3)) {
    const m = haversine(s, q); if (m > 3000) continue;
    const n = near[q.cat] ??= { m: Infinity, n: 0 };
    if (m < n.m) { n.m = Math.round(m); n.name = q.name || undefined; }
    if (m <= 1000) n.n++;
  }
  const met = closest(metroStops, s); near.metro = { m: Math.round(met.m), name: met.x.name, n: near.metro?.n ?? 0 };
  // Full marks within half the limit for that kind of place, none at twice the limit.
  const parts = Object.entries(NEAR).map(([k, lim]) => Math.max(0, Math.min(1, (2 * lim - (near[k]?.m ?? Infinity)) / (1.5 * lim))));
  const { x: ar, m: arM } = closest(located, s), prices = {};
  // For each size, the closest area with at least 5 live listings or tenant reports.
  const around = located.map(a => ({ a, m: haversine(a, s) })).filter(x => x.m < 3000).sort((x, y) => x.m - y.m).map(x => x.a);
  for (const b of ['1', '2', '3', '4']) {
    const from = around.find(a => a.asking[b]?.n >= 5 || a.paid[b]); if (!from) continue;
    const ask = from.asking[b], paid = from.paid[b];
    prices[b] = { rent_est: ask?.n >= 5 ? { value: ask.median, basis: `median asking rent in ${from.name}, ${ask.n} live listings` } : { value: paid.median, basis: `what tenants pay around ${from.name}${paid.n ? `, ${paid.n} reports` : ''}` } };
  }
  const levels = s.own.map(o => parseInt(o.tags['building:levels'])).filter(n => n > 0 && n < 60);
  const flats = s.own.reduce((n, o) => n + (parseInt(o.tags['building:flats']) || 0), 0);
  const locality = closest(nearPlace(s, 2), s);
  const id = s.id;
  doc.push({ id, name: s.name, developer: s.tags.developer || s.tags.operator || null, kind: s.kind, locality: locality.m < 2500 ? locality.x.name : null, lat: +s.lat.toFixed(5), lng: +s.lng.toFixed(5),
    towers: s.own.length || null, floors: levels.length ? Math.max(...levels) : null, units: flats || null, acres: s.ring ? +(s.m2 / 4047).toFixed(1) : null,
    amenities: s.ring ? [...new Set(nearSport(s, 2).filter(q => inside(q, s.ring)).map(q => amenityOf(q.tags)).filter(Boolean))].sort() : [],
    nearby: near, score: +(10 * parts.reduce((a, b) => a + b, 0) / parts.length).toFixed(1), prices, area: arM < 3000 ? ar.slug : null,
    website: /^https?:\/\//.test(s.tags.website ?? '') ? s.tags.website : null, shape: s.own.length ? 'osm' : 'osm-site' });
  if (s.ring) features.push({ type: 'Feature', properties: { sid: id, role: 'site' }, geometry: { type: 'Polygon', coordinates: [s.ring] } });
  for (const o of s.own) features.push({ type: 'Feature', properties: { sid: id, role: 'bld', h: Math.round(parseFloat(o.tags.height) || (parseInt(o.tags['building:levels']) || 4) * 3.2) }, geometry: { type: 'Polygon', coordinates: [o.ring] } });
}

// --- rents tenants report for named societies
const socLost = [];
for (const c of com.societies) {
  const hit = doc.filter(s => normName(s.name).startsWith(normName(c.name))).sort((a, b) => (b.towers ?? 0) - (a.towers ?? 0))[0];
  if (!hit) { socLost.push(c.name); continue; }
  for (const b in c.paid) (hit.prices[b] ??= {}).rent = { median: c.paid[b] };
  // Drop area guesses for sizes smaller than any reported here; the society probably has none.
  const least = Math.min(...Object.keys(c.paid).map(Number));
  for (const b in hit.prices) if (!hit.prices[b].rent && +b < least) delete hit.prices[b];
  hit.reports = c.n; hit.rent_url = c.url;
}
await writeFile(geoFile, JSON.stringify(geo));

// Offices and neighbourhoods for instant local search
const names = new Map();
for (const e of [...places.map(p => ({ ...p, kind: p.kind })), ...workRaw.map(e => ({ name: e.tags['name:en'] || e.tags.name, kind: 'workplace', lat: e.lat, lng: e.lng }))]) {
  if (!e.name || e.name.length < 3) continue;
  const k = e.name.toLowerCase() + e.lat.toFixed(2) + e.lng.toFixed(2);
  if (!names.has(k)) names.set(k, [e.name, e.kind, +e.lat.toFixed(5), +e.lng.toFixed(5)]);
}
const meta = { refreshed: new Date().toISOString(), askingAsOf: rows[0].as_of, paidAsOf: com.asOf, unplacedAreas: lost, unplacedSocieties: socLost };
if (doc.length < 1000) throw new Error(`Only ${doc.length} societies were built; keeping the old data`);
await Promise.all([save('areas.json', { meta, areas: located }), save('pois.json', pois), save('names.json', [...names.values()]),
  save('bangalore.json', doc), save('bangalore-shapes.geojson', { type: 'FeatureCollection', features })]);
const tally = f => doc.filter(f).length;
console.log(`${doc.length} societies (${tally(s => s.kind === 'apartment')} apartments, ${tally(s => s.kind === 'villa')} villas), ${tally(s => s.acres)} with boundaries, ${tally(s => s.floors)} with floor counts, ${tally(s => s.amenities.length)} with mapped amenities`);
console.log(`${tally(s => Object.values(s.prices).some(p => p.rent))} with reported rents, ${tally(s => Object.keys(s.prices).length)} with an area rent; ${located.length} areas, ${pois.length} places`);
if (lost.length) console.log('Areas not placed:', lost.join(', '));
if (socLost.length) console.log('Reported societies not on the map:', socLost.join(', '));
