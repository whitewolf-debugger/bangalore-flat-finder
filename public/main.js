// Flat Finder for Bengaluru. Built on kairothq/flat-finder (MIT): its map, filters, cards, lists and tour,
// with open data in place of portal listings, plus commute, place search, area rents and saved flats.
import * as maplibregl from './vendor/maplibre-gl.mjs';
import { addBaseLayers, addPlaceLayers, addSocietyLayers, BASE_MODES, circle, createMap, OVERVIEW, setBaseMode, setHighlights, setLayerData, setSelected, setStates, startPulse } from './map.js';
import { searchSocieties } from './search.js';
import { commuteOf, DEFAULT_CRITERIA, formatINR, matchSociety, NEAR, priceFor, RANK, reasons } from './filters.js';
import { checkFlat, FEATURES, haversine, inr, inrShort, moveInCost, parseListing, rentFor, walkMin } from './logic.js';
import { commuteTimes, drivingRoute, fullSearch, LOCAL, loadData, loadFlats, quickSearch, storeFlats } from './api.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mobile = matchMedia('(max-width: 700px)').matches;
const params = new URLSearchParams(location.search);
const store = { // localStorage can be missing or blocked: never let it break the page
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};
/** Builds DOM nodes; text is always inserted as text, so listing content can't inject markup. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter(k => k != null && k !== false));
  return el;
}
const KINDS = [
  ['apartment', 'Apartments', '<path d="M5 21V4h9v17M14 9h5v12M8 7h3M8 11h3M8 15h3"/>'],
  ['villa', 'Villas', '<path d="M3 11l9-7 9 7M5 9.5V20h14V9.5M10 20v-5h4v5"/>'],
];
const MAIN_AMENITIES = ['Swimming pool', 'Gym', 'Clubhouse', 'Kids play area', 'Tennis court', 'Badminton court', 'Basketball court', 'Squash court'];
const STATE_LABEL = { match: 'Matches your search', probable: 'Likely fits', unknown: 'Not enough data', no: 'Does not match' };
const CATS = {
  metro: ['Metro', '#7b2d8b'], bus: ['Bus stops', '#33658a'], train: ['Railway', '#4a4e69'], grocery: ['Groceries', '#2b8a3e'], pharmacy: ['Pharmacy', '#0b7285'],
  hospital: ['Hospital', '#c92a2a'], clinic: ['Clinic', '#e8590c'], bank: ['Bank and ATM', '#5c677d'], food: ['Restaurants and cafes', '#d9480f'], gym: ['Gym and sports', '#364fc7'],
  park: ['Parks', '#5c940d'], school: ['Schools', '#a16207'], college: ['Colleges', '#8a5a1f'], laundry: ['Laundry', '#1098ad'], fuel: ['Fuel and EV', '#495057'],
  mall: ['Malls and cinemas', '#a61e4d'], police: ['Police', '#1c3d8f'], worship: ['Places of worship', '#b08900'],
};
const saved = store.get('ff-search', {});
let crit = { ...structuredClone(DEFAULT_CRITERIA), ...saved, q: '', only: null, around: null };
const S = { work: null, work2: null, radius: 1000, cats: ['metro', 'grocery', 'pharmacy', 'hospital', 'gym', 'park'], flat: { furnishing: '', tenant: '', depositMonths: 0, moveIn: '', minSqft: 0, features: [], status: '' }, ...store.get('ff-place', {}) };
const persist = () => { store.set('ff-place', S); const { q, only, around, ...keep } = crit; store.set('ff-search', keep); };
let baseMode = BASE_MODES.includes(params.get('map')) ? params.get('map') : store.get('ff-base', 'streets');
let sortBy = 'best', byId, map, selected = null, view = null, place = null, route = null, picking = null, states = new Map(), tourTimer = null, myList = [];
const highlights = { glow: true, bounds: true, labels: true, ...store.get('ff-highlights', {}) };

const [{ meta, areas }, societies, shapes, poiRows, nameRows, flats] = await Promise.all([...['areas.json', 'bangalore.json', 'bangalore-shapes.geojson', 'pois.json', 'names.json'].map(loadData), loadFlats()])
  .catch((e) => { document.body.prepend(h('p', { style: 'position:fixed;z-index:9;top:50%;left:30px' }, 'Could not load the map data. Reload in a minute. ' + e.message)); throw e; });
const pois = poiRows.map(([cat, name, lat, lng]) => ({ cat, name, lat, lng }));
function around(p, radius) {
  const dLat = radius / 110500, dLng = radius / 108000, out = {};
  for (const x of pois) {
    if (Math.abs(x.lat - p.lat) > dLat || Math.abs(x.lng - p.lng) > dLng) continue;
    const d = haversine(p, x);
    if (d <= radius) (out[x.cat] ??= []).push({ ...x, d });
  }
  for (const k in out) out[k].sort((a, b) => a.d - b.d);
  return out;
}
const nearest = (list, p) => list.reduce((b, x) => { const d = haversine(p, x); return d < b.d ? { x, d } : b; }, { x: null, d: Infinity });
const metros = pois.filter((p) => p.cat === 'metro');
const nearestMetro = (p) => { const n = nearest(metros, p); return { ...n.x, d: n.d }; };
const nearestArea = (p) => { const n = nearest(areas, p); return { a: n.x, d: n.d }; };
const metres = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);
const mins = (m) => (m == null ? 'unknown' : `${Math.round(m)} min`);
const oneBhk = () => String(crit.bhk.length ? Math.min(...crit.bhk) : 2);

function boot() {
  byId = new Map(societies.map((s) => [s.id, s]));
  myList = (params.get('list')?.split(',') ?? store.get('ff-list', [])).filter((id) => byId.has(id));
  const live = areas.reduce((n, a) => n + Object.values(a.asking).reduce((x, v) => x + v.n, 0), 0);
  $('note').textContent = `${societies.length.toLocaleString()} societies from OpenStreetMap · ${live} live rentals behind the area rents · updated ${new Date(meta.refreshed).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`;
  $('about').textContent = `Area rents: RentWise (CC BY 4.0), ${meta.askingAsOf}, and tenant reports on bengaluru.rent, ${meta.paidAsOf}. Societies, amenities and places: OpenStreetMap contributors. ~ marks a rent estimated from the area. A society shown here is a building, not a confirmed vacancy.`;
  $('dl-results').onclick = exportResults;
  buildFilters(); buildSearch(); buildList(); buildControls(); buildOnboarding(); buildMobile(); hintTilt();
  try { map = createMap('map', { mobile }); window.__map = map; } catch {
    $('note').textContent = 'Your browser could not start WebGL, so the 3D map is off. Filters and results still work.';
    applyFilters(); loadCommutes(); return;
  }
  const points = { type: 'FeatureCollection', features: societies.map((s) => ({ type: 'Feature', properties: { sid: s.id, name: s.name, show: 1 }, geometry: { type: 'Point', coordinates: [s.lng, s.lat] } })) };
  map.once('style.load', () => {
    addSocietyLayers(map, shapes, points); addBaseLayers(map); addPlaceLayers(map);
    setBaseMode(map, baseMode); setHighlights(map, highlights); startPulse(map);
    for (const ev of ['dragstart', 'wheel', 'touchstart']) map.on(ev, (e) => { if (e.originalEvent) stopTour(); });
    const HOT = ['near', 'bld', 'site-fill', 'glow'];
    map.on('mousemove', (e) => { map.getCanvas().style.cursor = picking ? 'crosshair' : hit(e, HOT) ? 'pointer' : ''; });
    map.on('click', (e) => {
      stopTour();
      const here = { lng: +e.lngLat.lng.toFixed(6), lat: +e.lngLat.lat.toFixed(6) };
      if (picking) { const done = picking; picking = null; done(here); return; }
      const f = hit(e, HOT);
      if (f?.layer.id === 'near') new maplibregl.Popup({ closeButton: false }).setLngLat(f.geometry.coordinates).setDOMContent(h('div', {}, h('b', {}, f.properties.name), h('div', {}, f.properties.info))).addTo(map);
      else if (f) openSociety(f.properties.sid);
      else openPlace({ ...here, name: 'Dropped pin' });
    });
    intro();
  });
  loadCommutes();
}
// Societies filtered out are invisible, so clicks pass through them.
const hit = (e, layers) => map.queryRenderedFeatures(e.point, { layers }).find((f) => !f.properties.sid || states.get(f.properties.sid) !== 'no');

function intro() {
  if (params.get('open')) { map.jumpTo(OVERVIEW); applyFilters(); setTimeout(() => openSociety(params.get('open')), 300); return; }
  if (mobile || params.has('nointro') || store.get('ff-onboarded', false)) { if (!mobile) map.jumpTo(OVERVIEW); applyFilters(true); return; }
  setStates(map, societies.map((s) => [s.id, 'no']));
  map.jumpTo({ center: [78.5, 22.5], zoom: 2.2, pitch: 0, bearing: 0 });
  setTimeout(() => map.flyTo({ ...OVERVIEW, duration: 4250, curve: 1.6, essential: true }), 250);
  map.once('moveend', () => applyFilters(true));
}

// ---------- filters ----------
// Two-handle slider: a low and a high end, with a value bubble on the handle being moved or hovered.
function dualRange(el, { min, max, step, fmt, onChange }) {
  el.classList.add('dual');
  el.innerHTML = '<div class="track"><i></i></div><input type="range" class="lo" aria-label="Lowest"><input type="range" class="hi" aria-label="Highest"><b class="bubble blo"></b><b class="bubble bhi"></b>';
  const lo = el.querySelector('.lo'), hi = el.querySelector('.hi'), fill = el.querySelector('.track i');
  const api = {
    cfg: { min, max, step, fmt },
    set(a, b) { lo.value = a; hi.value = b; api.paint(); },
    get() { return [+lo.value, +hi.value]; },
    reconfig(c) { Object.assign(api.cfg, c); for (const r of [lo, hi]) { r.min = api.cfg.min; r.max = api.cfg.max; r.step = api.cfg.step; } },
    paint() {
      const { min: a, max: b, fmt: f } = api.cfg;
      const pa = ((+lo.value - a) / (b - a)) * 100, pb = ((+hi.value - a) / (b - a)) * 100;
      fill.style.left = pa + '%'; fill.style.width = (pb - pa) + '%';
      const [l, h] = el.querySelectorAll('.bubble');
      l.style.left = pa + '%'; h.style.left = pb + '%';
      l.textContent = f(+lo.value, 'lo'); h.textContent = f(+hi.value, 'hi');
    },
  };
  api.reconfig({});
  const move = (which) => () => {
    if (+lo.value > +hi.value) (which === 'lo' ? lo : hi).value = which === 'lo' ? hi.value : lo.value;
    el.classList.add('active'); api.paint(); onChange(...api.get());
  };
  lo.oninput = move('lo'); hi.oninput = move('hi');
  for (const r of [lo, hi]) r.onpointerup = r.onblur = () => el.classList.remove('active');
  return api;
}

let redrawFilters = () => {};
function buildFilters() {
  const rent = dualRange($('f-price'), { min: 0, max: 200, step: 1, fmt: (v, end) => (end === 'hi' && v >= 200 ? 'Any' : v ? `${formatINR(v * 1000)}/mo` : '₹0'),
    onChange: (a, b) => { crit.minRent = a > 0 ? a * 1000 : null; crit.maxRent = b >= 200 ? null : b * 1000; labels(); applyFilters(); } });
  const both = () => { redrawFilters(); applyFilters(); };
  const freq = new Map();
  for (const s of societies) for (const a of s.amenities) freq.set(a, (freq.get(a) || 0) + 1);
  const amenities = [...MAIN_AMENITIES.filter((a) => freq.has(a)), ...[...freq.keys()].filter((a) => !MAIN_AMENITIES.includes(a))];
  function labels() {
    const f = (v) => formatINR(v), { minRent: a, maxRent: b } = crit;
    $('v-price').textContent = a && b ? `${f(a)} to ${f(b)}` : a ? `from ${f(a)}` : b ? `up to ${f(b)}` : 'Any';
    $('v-commute').textContent = crit.maxCommute ? `up to ${crit.maxCommute} min` : 'Any';
    $('v-traffic').textContent = `× ${crit.traffic.toFixed(1)}`;
  }
  redrawFilters = () => {
    $('f-kind').replaceChildren(...KINDS.map(([k, l, icon]) => chip(`<svg viewBox="0 0 24 24">${icon}</svg><span>${l}</span>`, crit.kinds.includes(k), () => { toggle(crit.kinds, k); both(); }, 'tile')));
    $('f-bhk').replaceChildren(...[1, 2, 3, 4].map((n) => chip(n === 4 ? '4+' : String(n), crit.bhk.includes(n), () => { toggle(crit.bhk, n); both(); })));
    $('f-near').replaceChildren(...Object.entries(NEAR).map(([k, n]) => chip(`${n.label} <small>${metres(n.m).replace('.0', '')}</small>`, crit.near.includes(k), () => { toggle(crit.near, k); both(); })));
    $('f-amen').replaceChildren(...amenities.map((a) => chip(`${esc(a)} <small>${freq.get(a)}</small>`, crit.amenities.includes(a), () => { toggle(crit.amenities, a); both(); })));
    rent.set((crit.minRent || 0) / 1000, crit.maxRent ? crit.maxRent / 1000 : 200);
    $('f-commute').value = crit.maxCommute ?? 125; $('f-traffic').value = crit.traffic;
    $('commute-opts').hidden = !S.work;
    $('work-list').replaceChildren(...['work', 'work2'].filter((k) => S[k]).map((k) => h('div', { cls: 'pill' }, h('span', {}, h('b', {}, S[k].name)), h('button', { cls: 'iconbtn', 'aria-label': `Remove ${S[k].name}`, onclick: () => removeWork(k) }, '×'))));
    $('work-q').hidden = !!S.work2;
    $('work-q').placeholder = S.work ? 'Add a second workplace' : 'Your office, tech park or college';
    $('around-pill').hidden = !crit.around;
    if (crit.around) $('around-pill').replaceChildren(h('span', {}, `Within ${metres(crit.around.m)} of `, h('b', {}, crit.around.name)), h('button', { cls: 'iconbtn', 'aria-label': 'Clear', onclick: () => { crit.around = null; both(); } }, '×'));
    $('f-only').checked = !!crit.only;
    labels();
  };
  $('f-commute').oninput = (e) => { crit.maxCommute = +e.target.value > 120 ? null : +e.target.value; labels(); applyFilters(); };
  $('f-traffic').oninput = (e) => { crit.traffic = +e.target.value; labels(); applyFilters(); };
  $('work-q').oninput = (e) => suggest(e.target.value, $('work-hits'), (p) => { $('work-q').value = ''; setWork(p); });
  $('f-sort').onchange = () => { sortBy = $('f-sort').value; renderResults(); };
  $('btn-reset').onclick = () => { crit = structuredClone(DEFAULT_CRITERIA); both(); };
  $('btn-tour').onclick = tour;
  $('btn-areas').onclick = () => showAreas();
  $('btn-flats').onclick = () => showFlats();
  $('btn-hide').onclick = () => document.body.classList.toggle('bare');
  redrawFilters();
}
function chip(label, on, onClick, cls = 'chip') {
  const b = document.createElement('button');
  b.className = cls + (on ? ' on' : ''); b.innerHTML = label; b.onclick = onClick;
  if (cls !== 'linkbtn') b.setAttribute('aria-pressed', String(!!on));
  return b;
}
const toggle = (arr, v) => { const i = arr.indexOf(v); i >= 0 ? arr.splice(i, 1) : arr.push(v); };

// ---------- commute ----------
function setWork(p, key = S.work ? 'work2' : 'work') { S[key] = { name: p.name, lat: p.lat, lng: p.lng }; if (key === 'work' && !crit.maxCommute) crit.maxCommute = 60; toast(`Measuring commutes to ${p.name}…`); loadCommutes(); }
function removeWork(k) { if (k === 'work') { S.work = S.work2; S.work2 = null; } else S.work2 = null; route = null; loadCommutes(); }
/** Societies are grouped into cells about 1.3 km wide and share a measurement, to go easy on the free routing service. */
async function loadCommutes() {
  redrawFilters(); drawPlace();
  for (const key of ['work', 'work2']) {
    const w = S[key], all = [...societies, ...areas, ...flats];
    if (!w) { all.forEach((x) => { if (x.commute) delete x.commute[key]; }); continue; }
    const cells = new Map();
    for (const x of all) { const c = `${Math.round(x.lat * 83)},${Math.round(x.lng * 83)}`; cells.has(c) ? cells.get(c).push(x) : cells.set(c, [x]); }
    const groups = [...cells.values()];
    try {
      const r = await commuteTimes(groups.map((g) => g[0]), w);
      if (S[key] !== w) return; // changed while we were waiting
      groups.forEach((g, i) => g.forEach((x) => ((x.commute ??= {})[key] = r[i])));
    } catch (e) { all.forEach((x) => { if (x.commute) delete x.commute[key]; }); toast('Commute times are unavailable. ' + e.message); }
  }
  applyFilters();
  view?.();
}
async function showRoute(p) {
  try {
    route = await drivingRoute(p, S.work); drawPlace();
    const b = new maplibregl.LngLatBounds(); route.geometry.coordinates.forEach((c) => b.extend(c));
    map.fitBounds(b, { padding: pad(), maxZoom: 15 }); toast(`${route.km.toFixed(1)} km, about ${mins(route.min * crit.traffic)} with traffic`);
  } catch (e) { toast(e.message); }
}
const pad = () => (mobile ? 40 : { top: 90, bottom: 90, left: 380, right: 460 });

// ---------- apply and results ----------
let waveTimer = null;
function applyFilters(wave = false) {
  persist();
  const next = new Map(societies.map((s) => [s.id, matchSociety(s, crit)]));
  const changed = [...next].filter(([id, st]) => states.get(id) !== st || wave);
  states = next;
  clearInterval(waveTimer);
  if (wave && map) {
    const c = { lng: OVERVIEW.center[0], lat: OVERVIEW.center[1] };
    changed.sort((a, b) => haversine(byId.get(a[0]), c) - haversine(byId.get(b[0]), c));
    let i = 0; const per = Math.ceil(changed.length / 30);
    waveTimer = setInterval(() => { setStates(map, changed.slice(i, i + per)); i += per; if (i >= changed.length) clearInterval(waveTimer); }, 50);
  } else if (map?.getSource?.('shapes')) setStates(map, next); // full set: an interrupted wave leaves nothing stale
  renderResults(); drawFlats();
}
const FITS = ['match', 'probable'];
function ranked() {
  const price = (s) => priceFor(s, crit.bhk)?.value ?? Infinity, com = (s) => commuteOf(s, crit) ?? Infinity;
  const by = {
    best: (a, b) => RANK[states.get(b.id)] - RANK[states.get(a.id)] || best(b) - best(a),
    score: (a, b) => b.score - a.score, price: (a, b) => price(a) - price(b), commute: (a, b) => com(a) - com(b) || b.score - a.score, size: (a, b) => (b.acres || 0) - (a.acres || 0),
  }[sortBy];
  return societies.filter((s) => FITS.includes(states.get(s.id))).sort(by);
}
// Best match: what is nearby, a shorter commute, and a little for shared amenities.
const best = (s) => { const c = commuteOf(s, crit); return s.score + (c == null ? 0 : 5 * Math.max(0, 1 - c / (crit.maxCommute || 90))) + Math.min(2, s.amenities.length / 2); };
let shown = 25;
function renderResults() {
  const n = { match: 0, probable: 0, unknown: 0 };
  for (const st of states.values()) if (st in n) n[st]++;
  animateNumber($('count'), n.match + n.probable);
  $('count-sub').textContent = [n.probable && `${n.probable.toLocaleString()} go by their area's rent`, n.unknown && `${n.unknown.toLocaleString()} more lack data to tell`].filter(Boolean).join(' · ');
  $('v-list').textContent = myList.length ? `${myList.length} saved` : 'empty';
  const all = ranked(), ol = document.createElement('ol');
  ol.className = 'results'; ol.replaceChildren(...all.slice(0, shown).map(resultItem));
  $('results').replaceChildren(ol, ...(all.length > shown ? [chip(`Show more (${(all.length - shown).toLocaleString()} left)`, false, () => { shown += 50; renderResults(); }, 'linkbtn')] : []),
    ...(!all.length ? [h('p', { cls: 'hint' }, 'Nothing fits every filter. Raise the rent or commute limit, or remove a must-have.')] : []));
}
function resultItem(s) {
  const p = priceFor(s, crit.bhk), c = commuteOf(s, crit);
  return h('li', { tabindex: 0, onclick: () => { stopTour(); openSociety(s.id); }, onkeydown: (e) => { if (e.key === 'Enter') openSociety(s.id); } },
    h('span', { cls: 'nm' }, (myList.includes(s.id) ? '★ ' : '') + s.name, h('small', {}, [s.locality, c != null && `~${mins(c)} commute`].filter(Boolean).join(' · '))),
    h('span', { cls: 'tag ' + states.get(s.id) }, p ? `${p.estimated ? '~' : ''}${formatINR(p.value)}/mo` : 'rent unknown', h('small', {}, `nearby ${s.score}`)));
}
function animateNumber(el, to) {
  const from = +el.textContent.replace(/,/g, '') || 0;
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.max(0, Math.min(1, (t - t0) / 700));
    el.textContent = Math.round(from + (to - from) * (1 - (1 - k) ** 3)).toLocaleString();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- right-hand card: a society, a place, an area, or your flats ----------
function setCard(render) { view = () => { const c = $('card'), top = c.scrollTop; c.replaceChildren(...[render()].flat(4).filter(Boolean)); c.scrollTop = top; }; view(); $('card').hidden = false; $('card').scrollTop = 0; document.body.classList.add('has-card'); if (mobile) showMobile('society'); }
function closeCard() {
  $('card').hidden = true; document.body.classList.remove('has-card');
  if (mobile) showMobile('search');
  if (map && selected) setSelected(map, null, selected);
  selected = null; view = null; place = null; route = null; drawPlace();
}
function leaveSociety() { if (map && selected) setSelected(map, null, selected); selected = null; route = null; }
const head = (left, extra) => h('div', { cls: 'card-head' }, h('div', {}, left), h('div', { cls: 'row-gap' }, extra, h('button', { cls: 'iconbtn', id: 'c-close', 'aria-label': 'Close', onclick: () => { stopTour(); closeCard(); } }, '×')));
const link = (text, href, cls = 'btnlink') => h('a', { cls, href, target: '_blank', rel: 'noopener noreferrer' }, text);
const google = (q) => 'https://www.google.com/search?q=' + encodeURIComponent(q);
const btn = (text, onclick, cls = 'ghost') => h('button', { cls, type: 'button', onclick }, text);
const fly = (p, zoom) => map?.flyTo({ center: [p.lng, p.lat], zoom, pitch: is3d ? 58 : 0, duration: 2200, essential: true, offset: mobile ? [0, -80] : [-40, 0] });

function openSociety(sid, { move = true } = {}) {
  const s = byId.get(sid); if (!s) return;
  place = null; route = null;
  if (map?.getSource('shapes')) setSelected(map, sid, selected);
  selected = sid; drawPlace();
  if (move) fly(s, 16.4);
  setCard(() => societyCard(s));
}
function societyCard(s) {
  const st = states.get(s.id), c = commuteOf(s, crit), a = areas.find((x) => x.slug === s.area), inList = myList.includes(s.id);
  const why = reasons(s, crit), search = `"${s.name}" ${s.locality ?? ''} Bangalore flat for rent`;
  const rows = Object.entries(s.prices).filter(([b]) => !crit.bhk.length || crit.bhk.includes(+b)).map(([b, p]) => h('tr', {}, h('td', {}, `${b}${b === '4' ? '+' : ''} BHK`),
    h('td', {}, p.rent ? [h('b', {}, `${inr(p.rent.median)}/mo`), h('div', { cls: 'fine' }, 'median reported by tenants here')] : [h('b', { cls: 'est' }, `~${inr(p.rent_est.value)}/mo`), h('div', { cls: 'fine' }, p.rent_est.basis)])));
  return [head(h('span', { cls: 'badge ' + st }, STATE_LABEL[st]), h('button', { cls: 'iconbtn star' + (inList ? ' on' : ''), title: inList ? 'Remove from my list' : 'Add to my list', onclick: () => { toggle(myList, s.id); saveList(); renderResults(); view(); } }, inList ? '★' : '☆')),
    h('h2', {}, s.name),
    why.no.length > 0 && h('div', { cls: 'fail' }, 'Ruled out by: ' + why.no.join(', ')), why.unknown.length > 0 && h('div', { cls: 'meta' }, 'Not recorded: ' + why.unknown.join(', ')),
    h('div', { cls: 'meta' }, [s.developer, s.locality, s.kind === 'villa' ? 'Villas' : 'Apartments'].filter(Boolean).join(' · ')),
    h('div', { cls: 'meta' }, [s.towers && `${s.towers} building${s.towers > 1 ? 's' : ''} mapped`, s.floors && `up to ${s.floors} floors`, s.units && `${s.units} flats`, s.acres && `${s.acres} acres`].filter(Boolean).join(' · ')),
    h('div', { cls: 'score' }, h('div', { cls: 'big' }, String(s.score), h('small', {}, '/10')), h('div', { cls: 'parts' }, h('span', {}, h('b', {}, 'Location score')), h('span', { cls: 'fine' }, 'How close metro, shops, hospital, park, school and other daily needs are'))),
    h('h4', {}, 'Find flats available here'), h('div', { cls: 'links' }, link('NoBroker', google(search + ' site:nobroker.in')), link('MagicBricks', google(search + ' site:magicbricks.com')), link('99acres, Housing', google(search + ' (site:99acres.com OR site:housing.com)')), link('All sites', google(search))),
    h('div', { cls: 'links' }, btn('Save a flat here', () => flatForm({ lat: s.lat, lng: s.lng, title: s.name }), 'primary'), a && btn(`Rents in ${a.name}`, () => openArea(a))),
    h('h4', {}, 'Monthly rent'), rows.length ? h('table', {}, rows) : h('div', { cls: 'fine' }, 'No rent data near this society yet.'),
    s.rent_url && h('div', { cls: 'fine' }, `From ${s.reports} tenant reports. `, link('See them', s.rent_url, '')),
    h('h4', {}, 'Commute'), commuteLine(s, c),
    h('h4', {}, 'Nearby'), h('div', { cls: 'near' }, Object.entries(NEAR).map(([k, n]) => { const v = s.nearby[k]; return h('div', {}, h('span', {}, n.label), h('b', {}, v ? metres(v.m) : '–'), h('small', {}, v ? [v.name, v.n > 1 && `${v.n} within 1 km`].filter(Boolean).join(' · ') : 'none mapped within 3 km')); })),
    btn('Show everything nearby on the map', () => openPlace({ name: s.name, lat: s.lat, lng: s.lng }), 'linkbtn'),
    h('h4', {}, 'Amenities'), s.amenities.length ? h('div', { cls: 'amen' }, s.amenities.map((x) => h('span', { cls: crit.amenities.includes(x) ? 'hit' : '' }, x))) : h('div', { cls: 'fine' }, 'None drawn on OpenStreetMap yet. That doesn’t mean there are none, so ask.'),
    h('div', { cls: 'links' }, link('Reviews and photos on Google Maps', 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${s.name}, ${s.locality ?? ''}, Bengaluru`)), link('Check RERA registration', 'https://rera.karnataka.gov.in/viewAllProjects', ''), s.website && link('Website', s.website, '')),
    h('div', { cls: 'fine' }, s.shape === 'osm' ? 'Building outlines from OpenStreetMap.' : 'Boundary from OpenStreetMap. Its buildings aren’t drawn yet.')];
}
function commuteLine(p, c) {
  if (!S.work) return h('div', { cls: 'fine' }, 'Add your workplace in the left panel to see this.');
  return h('div', {}, c == null ? 'Not available' : `About ${mins(c)} by road to ${S.work.name}${S.work2 ? ' or ' + S.work2.name + ', whichever is farther' : ''}. `, btn('Show route', () => showRoute(p), 'linkbtn'), ' ',
    link('Check live traffic', `https://www.google.com/maps/dir/?api=1&origin=${p.lat},${p.lng}&destination=${S.work.lat},${S.work.lng}&travelmode=driving`, ''));
}

function openPlace(p) { leaveSociety(); place = { name: p.name, detail: p.detail, lat: p.lat, lng: p.lng }; drawPlace(); fly(place, Math.max(map?.getZoom() ?? 15, 14.8)); setCard(placeCard); }
function placeCard() {
  const p = place, near = around(p, S.radius), m = nearestMetro(p), na = nearestArea(p);
  const socs = societies.map((s) => ({ s, d: haversine(p, s) })).filter((x) => x.d <= S.radius).sort((a, b) => RANK[states.get(b.s.id)] - RANK[states.get(a.s.id)] || a.d - b.d);
  const out = h('b', {}, metres(S.radius));
  return [head(h('span', { cls: 'badge match' }, 'Place')), h('h2', {}, p.name), p.detail && h('div', { cls: 'meta' }, p.detail),
    h('div', { cls: 'links' }, btn(`Only societies within ${metres(S.radius)}`, () => { crit.around = { name: p.name, lat: p.lat, lng: p.lng, m: S.radius }; redrawFilters(); applyFilters(); view(); }, 'primary'), btn('I work here', () => setWork(p)), btn('Save a flat here', () => flatForm(p)), S.work && btn('Route to work', () => showRoute(p))),
    h('div', { cls: 'meta' }, `Nearest metro: ${m.name}, ${metres(m.d)}. `, na.d < 4000 && btn(`Rents in ${na.a.name}`, () => openArea(na.a), 'linkbtn')),
    h('label', { cls: 'fine' }, 'Search within ', out, h('input', { type: 'range', min: 300, max: 5000, step: 100, value: S.radius, oninput: (e) => { S.radius = +e.target.value; out.textContent = metres(S.radius); persist(); clearTimeout(placeCard.t); placeCard.t = setTimeout(() => { drawPlace(); view?.(); }, 300); } })),
    h('h4', {}, 'Around here'), h('div', { cls: 'cats' }, Object.entries(CATS).map(([k, [t, color]]) => { const l = near[k] ?? [];
      return h('div', {}, h('input', { type: 'checkbox', checked: S.cats.includes(k), 'aria-label': `Show ${t} on the map`, onchange: () => { toggle(S.cats, k); persist(); drawPlace(); } }), h('i', { style: 'background:' + color }),
        l.length ? h('details', {}, h('summary', {}, `${t}: ${l.length}, nearest ${walkMin(l[0].d)} min walk`), l.slice(0, 8).map((q) => btn(`${q.name || 'Unnamed'}, ${walkMin(q.d)} min`, () => map?.flyTo({ center: [q.lng, q.lat], zoom: 17 }), 'linkbtn'))) : h('span', { cls: 'fine' }, `${t}: none mapped`)); })),
    h('h4', {}, `Societies here (${socs.length})`), h('ol', { cls: 'results' }, socs.slice(0, 20).map((x) => resultItem(x.s))),
    h('div', { cls: 'fine' }, 'Places come from OpenStreetMap, so small shops can be missing. Walking times are estimated from straight-line distance.')];
}

// ---------- areas ----------
const areaRow = (a) => { const b = oneBhk(), r = rentFor(a, b), c = commuteOf(a, crit); return { a, r, c, fits: r && (!crit.maxRent || r.value <= crit.maxRent) && !(crit.maxCommute && c > crit.maxCommute) }; };
function showAreas() {
  leaveSociety(); place = null; drawPlace();
  setCard(() => { const b = oneBhk(), rows = areas.map(areaRow).filter((x) => x.r).sort((x, y) => y.fits - x.fits || x.r.value - y.r.value);
    return [head(h('span', { cls: 'badge match' }, `${rows.filter((x) => x.fits).length} of ${rows.length} fit`)), h('h2', {}, `Areas for a ${b} BHK`), h('div', { cls: 'fine' }, 'Cheapest first, using your rent and commute limits.'),
      h('ol', { cls: 'results' }, rows.map(({ a, r, c, fits }) => h('li', { style: fits ? null : 'opacity:.55', tabindex: 0, onclick: () => openArea(a), onkeydown: (e) => { if (e.key === 'Enter') openArea(a); } }, h('span', { cls: 'nm' }, a.name, h('small', {}, [c != null && `~${mins(c)} commute`, `metro ${metres(nearestMetro(a).d)}`].filter(Boolean).join(' · '))),
        h('span', { cls: 'tag' }, inr(r.value), h('small', {}, r.basis === 'asking' ? `asking, ${r.n} live` : `tenants pay${r.n ? `, ${r.n} reports` : ''}`)))))]; });
}
// Areas whose own results page was checked on the portal; the rest open a site search.
const DIRECT = { nb: new Set('aecs-layout banashankari basavanagudi bellandur brookefield btm-layout domlur electronic-city epip-zone frazer-town haralur hebbal hsr-layout indiranagar jayanagar kammanahalli koramangala malleshwaram marathahalli munnekollal rt-nagar varthur vijayanagar vimanapura whitefield yelahanka'.split(' ')), mb: new Set('hsr-layout electronic-city btm-layout frazer-town sarjapur-road'.split(' ')) };
function openArea(a) {
  leaveSociety(); place = null; drawPlace(); fly(a, 14);
  setCard(() => { const size = `${oneBhk()} BHK flat for rent in ${a.name} Bangalore`, c = commuteOf(a, crit), us = a.slug.replaceAll('-', '_');
    return [head(btn('All areas', showAreas, 'linkbtn')), h('h2', {}, a.name), h('h4', {}, 'See flats available now'),
      h('div', { cls: 'links' }, link('NoBroker', DIRECT.nb.has(a.slug) ? `https://www.nobroker.in/flats-for-rent-in-${us}_bangalore` : google(size + ' site:nobroker.in')), link('MagicBricks', DIRECT.mb.has(a.slug) ? `https://www.magicbricks.com/flats-for-rent-in-${a.slug}-bangalore-pppfr` : google(size + ' site:magicbricks.com')),
        Object.keys(a.asking).length > 0 && link('RentWise', `https://rentwise.devshipit.com/bangalore/rent/${a.slug}`), Object.keys(a.paid).length > 0 && link('bengaluru.rent', `https://bengaluru.rent/${a.slug}`), link('99acres, Housing', google(size + ' (site:99acres.com OR site:housing.com)')), link('Flatmate groups', google(`flat and flatmates ${a.name} Bangalore site:facebook.com/groups`))),
      h('h4', {}, 'Monthly rent'), h('table', {}, h('tr', {}, ['Size', 'Asking (middle half)', 'Live', 'Tenants pay'].map((t) => h('th', {}, t))), ['1RK', '1', '2', '3', '4'].filter((b) => a.asking[b] || a.paid[b]).map((b) => { const k = a.asking[b], p = a.paid[b];
        return h('tr', {}, h('td', {}, b === '1RK' ? '1 RK' : b + ' BHK'), h('td', {}, k ? [h('b', {}, inrShort(k.median)), ` (${inrShort(k.p25)}–${inrShort(k.p75)})`] : '–'), h('td', {}, String(k?.n ?? '–')), h('td', {}, inrShort(p?.median))); })),
      h('h4', {}, 'Commute'), commuteLine(a, c),
      h('div', { cls: 'links' }, btn('Societies within 2 km', () => { crit.around = { name: a.name, lat: a.lat, lng: a.lng, m: 2000 }; redrawFilters(); applyFilters(); if (mobile) showMobile('search'); }, 'primary'), btn('What’s around', () => openPlace(a)))]; });
}

// ---------- saved flats ----------
const STATUS = { new: 'To contact', contacted: 'Contacted', visit: 'Visit planned', visited: 'Visited', shortlisted: 'Shortlisted', rejected: 'Rejected' };
function judgeFlat(f) {
  const r = checkFlat(f, { ...S.flat, budget: crit.maxRent }), c = commuteOf(f, crit);
  if (crit.bhk.length && f.bhk && !crit.bhk.includes(+f.bhk)) r.no.push('size');
  if (crit.maxCommute && c > crit.maxCommute) r.no.push('commute');
  if (S.flat.status ? (f.status || 'new') !== S.flat.status : f.status === 'rejected') r.no.push('status');
  return { ...r, pass: !r.no.length };
}
function showFlats() { leaveSociety(); place = null; drawPlace(); setCard(flatsCard); }
function flatsCard() {
  const F = S.flat, set = (p) => { Object.assign(F, p); persist(); drawFlats(); view(); };
  const select = (label, value, opts, on) => h('label', {}, label, h('select', { onchange: (e) => on(e.target.value) }, opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t))));
  const rows = flats.map((f) => ({ f, j: judgeFlat(f) })).sort((a, b) => b.j.pass - a.j.pass || (a.f.rent || 1e9) - (b.f.rent || 1e9));
  return [head(h('span', { cls: 'badge match' }, flats.length ? `${rows.filter((r) => r.j.pass).length} of ${flats.length} fit` : 'None yet')), h('h2', {}, 'My flats'),
    h('div', { cls: 'links' }, btn('Add a flat', () => flatForm({}), 'primary'), flats.length > 0 && btn('Export to spreadsheet', exportCsv)),
    !LOCAL && h('div', { cls: 'fine' }, 'Flats are saved only in this browser. Clearing its site data deletes them, so export a copy now and then.'),
    !flats.length && h('div', { cls: 'fine' }, 'Open a society or area, follow a link to its live listings, then add the flats you like. Paste the listing text and the details fill themselves in.'),
    h('details', { open: flatsCard.open, ontoggle: (e) => { flatsCard.open = e.target.open; } }, h('summary', {}, 'Flat filters'), h('div', { cls: 'grid' },
      select('Furnishing', F.furnishing, [['', 'Any'], ['full', 'Fully furnished'], ['semi', 'Semi-furnished'], ['none', 'Unfurnished']], (v) => set({ furnishing: v })), select('Rents to', F.tenant, [['', 'Any'], ['bachelor', 'Bachelors'], ['family', 'Families']], (v) => set({ tenant: v })),
      select('Deposit up to', F.depositMonths, [[0, 'Any'], [2, '2 months’ rent'], [3, '3 months’ rent'], [6, '6 months’ rent'], [10, '10 months’ rent']], (v) => set({ depositMonths: +v })), select('Status', F.status, [['', 'All except rejected'], ...Object.entries(STATUS)], (v) => set({ status: v })),
      h('label', {}, 'Available by', h('input', { type: 'date', value: F.moveIn, onchange: (e) => set({ moveIn: e.target.value }) })), h('label', {}, 'At least (sq ft)', h('input', { type: 'number', min: 0, value: F.minSqft || '', onchange: (e) => set({ minSqft: +e.target.value }) }))),
      h('div', { cls: 'chips' }, FEATURES.map(([k, t]) => h('button', { cls: 'chip' + (F.features.includes(k) ? ' on' : ''), onclick: () => { toggle(F.features, k); set({}); } }, t[0].toUpperCase() + t.slice(1)))), h('div', { cls: 'fine' }, 'If a listing doesn’t mention something, the flat stays with a reminder to ask.')),
    rows.map(({ f, j }) => { const na = nearestArea(f), own = nearest(societies.filter((x) => x.prices[f.bhk]?.rent), f), here = own.d < 250, ref = here ? { value: own.x.prices[f.bhk].rent.median } : na.d < 3000 && f.bhk ? rentFor(na.a, f.bhk) : null, refName = here ? own.x.name : na.a.name, diff = ref && f.rent ? Math.round((f.rent / ref.value - 1) * 100) : null, c = commuteOf(f, crit);
      return h('div', { cls: 'flat', style: j.pass ? null : 'opacity:.65', id: 'f-' + f.id }, h('div', { cls: 'row-between' }, h('b', {}, f.title || `${f.bhk === '1RK' ? '1 RK' : (f.bhk ?? '?') + ' BHK'} near ${na.a.name}`), h('b', {}, inr(f.rent))),
        h('div', {}, `${inr((f.rent || 0) + (f.maintenance || 0))} a month with maintenance. ${inr(moveInCost(f))} to move in.`),
        diff != null && h('div', { cls: diff > 15 || diff < -35 ? 'fail' : 'meta' }, diff < -35 ? `${-diff}% below the ${refName} median. Unusually cheap, so check for a scam.` : `${Math.abs(diff)}% ${diff >= 0 ? 'above' : 'below'} the ${refName} median of ${inrShort(ref.value)}`),
        h('div', { cls: 'fine' }, [c != null && `~${mins(c)} commute`, `metro ${metres(nearestMetro(f).d)}`, f.sqft && `${f.sqft} sq ft`, { full: 'fully furnished', semi: 'semi-furnished', none: 'unfurnished' }[f.furnishing]].filter(Boolean).join(' · ')),
        j.no.length > 0 && h('div', { cls: 'fail' }, 'Doesn’t fit: ' + j.no.join(', ')), j.ask.length > 0 && h('div', { cls: 'fine' }, 'Ask about: ' + j.ask.join(', ')), f.notes && h('div', { cls: 'fine' }, f.notes),
        h('div', { cls: 'links' }, h('select', { 'aria-label': 'Status', onchange: (e) => { f.status = e.target.value; saveFlats(); } }, Object.entries(STATUS).map(([v, t]) => h('option', { value: v, selected: (f.status || 'new') === v }, t))),
          btn('What’s nearby', () => openPlace({ name: f.title || 'Saved flat', lat: f.lat, lng: f.lng }), 'linkbtn'), btn('Edit', () => flatForm(f), 'linkbtn'), /^https?:\/\//i.test(f.url ?? '') && link('Listing', f.url, ''), f.contact && h('span', {}, f.contact))); })];
}
async function saveFlats() {
  try { await storeFlats(flats.map(({ commute, ...f }) => f)); } catch (e) { toast('Not saved. ' + e.message); }
  drawFlats(); view?.(); if (S.work) loadCommutes();
}
function exportCsv() {
  const cols = ['title', 'bhk', 'rent', 'maintenance', 'deposit', 'brokerage', 'sqft', 'furnishing', 'tenant', 'available', ...FEATURES.map(f => f[0]), 'status', 'contact', 'url', 'notes', 'lat', 'lng'];
  const cell = v => { let s = String(v ?? ''); if (/^[=+@-]/.test(s) && Number.isNaN(+s)) s = "'" + s; return `"${s.replaceAll('"', '""')}"`; };
  const a = h('a', { href: URL.createObjectURL(new Blob(['\ufeff' + [cols, ...flats.map(f => cols.map(c => f[c]))].map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' })), download: 'bengaluru-flats.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function flatForm(init) {
  const d = $('dlg'), isEdit = !!init.id, v = isEdit ? { ...init } : { lat: init.lat, lng: init.lng, title: init.title, status: 'new' };
  const where = h('b', {}), showWhere = name => (where.textContent = v.lat ? (name ?? `near ${nearestArea(v).a.name}`) : 'not set');
  const inputs = {}, field = (k, label, type = 'number', props = {}) => h('label', props.full ? { cls: 'full' } : {}, label, inputs[k] = h('input', { type, min: type === 'number' ? 0 : null, value: v[k] ?? '', ...props }));
  const pick = (k, label, opts) => h('label', {}, label, inputs[k] = h('select', {}, [['', 'Not sure'], ...opts].map(([x, t]) => h('option', { value: x }, t))));
  const tri = [['true', 'Yes'], ['false', 'No']], text = h('textarea', { rows: 3, placeholder: 'Paste the ad, listing text or WhatsApp message' }), hits = h('ul', { hidden: true, style: 'list-style:none;margin:0;padding:0' });
  const fill = o => { for (const k in inputs) if (o[k] != null) inputs[k].value = String(o[k]); };
  const read = () => { for (const [k, el] of Object.entries(inputs)) { const x = el.value.trim(); if (!x) delete v[k]; else v[k] = el.type === 'number' ? +x : x === 'true' ? true : x === 'false' ? false : x; } };
  d.replaceChildren(h('form', { onsubmit: e => { e.preventDefault(); read(); if (!v.lat) return toast('Set where the flat is first'); if (isEdit) flats[flats.indexOf(init)] = v; else flats.push({ ...v, id: crypto.randomUUID(), added: new Date().toISOString() }); d.close(); saveFlats(); showFlats(); map?.flyTo({ center: [v.lng, v.lat], zoom: 14.5 }); } },
    h('h2', {}, isEdit ? 'Edit flat' : 'Add a flat'), h('label', { style: 'margin-top:12px' }, 'Fill from text', text),
    h('button', { type: 'button', cls: 'ghost', style: 'margin:8px 0', onclick: () => { const o = parseListing(text.value), n = Object.keys(o).length; fill(o); if (o.lat) { v.lat = o.lat; v.lng = o.lng; showWhere(); } toast(n ? `Filled ${n} details. Check them before saving.` : 'Found no rent details in that text'); } }, 'Fill in details'),
    h('p', {}, 'Location: ', where, ' ', h('button', { type: 'button', cls: 'linkbtn', onclick: () => { d.close(); toast('Click the flat’s location on the map', 8000); picking = p => { v.lat = p.lat; v.lng = p.lng; showWhere('chosen on the map'); d.showModal(); }; } }, 'Pick on map')),
    h('input', { type: 'search', placeholder: 'Or search for the building or street', 'aria-label': 'Search flat location', oninput: e => suggest(e.target.value, hits, p => { v.lat = p.lat; v.lng = p.lng; showWhere(p.name); }) }), hits,
    h('div', { cls: 'grid', style: 'margin-top:12px' }, field('title', 'Name', 'text', { full: true, placeholder: 'e.g. 2 BHK, Sector 2, second floor' }), pick('bhk', 'Size', [['1RK', '1 RK'], ['1', '1 BHK'], ['2', '2 BHK'], ['3', '3 BHK'], ['4', '4+ BHK']]), field('rent', 'Rent a month (₹)', 'number', { required: true }),
      field('maintenance', 'Maintenance a month (₹)'), field('deposit', 'Deposit (₹)'), field('brokerage', 'Brokerage (₹)'), field('sqft', 'Floor area (sq ft)'), pick('furnishing', 'Furnishing', [['full', 'Fully furnished'], ['semi', 'Semi-furnished'], ['none', 'Unfurnished']]),
      pick('tenant', 'Rents to', [['anyone', 'Anyone'], ['family', 'Families only'], ['bachelor', 'Bachelors only']]), field('available', 'Available from', 'date'), field('contact', 'Contact', 'text'), FEATURES.map(([k, t]) => pick(k, t[0].toUpperCase() + t.slice(1), tri)), field('url', 'Listing link', 'url', { full: true }), field('notes', 'Notes', 'text', { full: true })),
    h('div', { cls: 'links', style: 'margin-top:16px' }, h('button', { cls: 'primary' }, 'Save flat'), h('button', { type: 'button', cls: 'ghost', onclick: () => d.close() }, 'Cancel'),
      isEdit && h('button', { type: 'button', cls: 'linkbtn fail', onclick: e => { if (e.target.dataset.sure) { flats.splice(flats.indexOf(init), 1); d.close(); saveFlats(); } else { e.target.dataset.sure = 1; e.target.textContent = 'Click again to delete for good'; } } }, 'Delete flat'))));
  fill(v); showWhere(); d.showModal();
}

// ---------- drawing on the map ----------
const markers = { flats: [], place: [] };
function pin(set, p, text, cls, onclick) {
  const el = h('button', { cls: 'pin ' + cls, title: p.name ?? p.title ?? '', onclick: (e) => { e.stopPropagation(); onclick?.(); } }, text);
  markers[set].push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(map));
}
function drawFlats() {
  $('btn-flats').textContent = flats.length ? `My flats (${flats.length})` : 'My flats';
  if (!map) return;
  markers.flats.splice(0).forEach((m) => m.remove());
  for (const f of flats) { const j = judgeFlat(f); pin('flats', f, f.rent ? inrShort(f.rent) : 'Flat', j.pass ? '' : 'off', () => { showFlats(); $('f-' + f.id)?.scrollIntoView({ block: 'center' }); }); }
}
function drawPlace() {
  if (!map?.getSource?.('near')) return;
  markers.place.splice(0).forEach((m) => m.remove());
  if (S.work) pin('place', S.work, S.work2 ? 'Work 1' : 'Work', 'work'); if (S.work2) pin('place', S.work2, 'Work 2', 'work');
  if (place) pin('place', place, place.name, 'focus');
  const near = place ? around(place, S.radius) : {};
  setLayerData(map, 'ring', place ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: circle(place, S.radius) } }] : []);
  setLayerData(map, 'route', route ? [{ type: 'Feature', properties: {}, geometry: route.geometry }] : []);
  setLayerData(map, 'near', S.cats.flatMap((c) => (near[c] ?? []).map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lng, p.lat] }, properties: { name: p.name || CATS[c][0], color: CATS[c][1], info: `${CATS[c][0]}, about ${walkMin(p.d)} min walk` } }))));
}

// ---------- search: societies, areas and any place ----------
const PLACE_RANK = { suburb: 0, town: 1, quarter: 2, neighbourhood: 2, workplace: 3, Metro: 3 };
const index = [
  ...societies.map((s) => ({ name: s.name, detail: `society, ${s.locality ?? 'Bengaluru'}`, lat: s.lat, lng: s.lng, sid: s.id, rank: 4 })),
  ...areas.map((a) => ({ name: a.name, detail: 'area with rents', lat: a.lat, lng: a.lng, slug: a.slug, rank: 0 })),
  ...nameRows.map(([name, detail, lat, lng]) => ({ name, detail, lat, lng })),
  ...pois.filter((p) => p.name && p.cat !== 'bus').map((p) => ({ name: p.name, detail: CATS[p.cat]?.[0], lat: p.lat, lng: p.lng })),
].map((p) => ({ ...p, key: p.name.toLowerCase() }));
function localSearch(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), out = [];
  for (const p of index) if (words.every(w => p.key.includes(w))) out.push([(p.key === words.join(' ') ? 0 : p.key.startsWith(words[0]) ? 10 : 20) + (p.rank ?? PLACE_RANK[p.detail] ?? 15) + p.key.length / 50, p]);
  return out.sort((a, b) => a[0] - b[0]).slice(0, 7).map(x => x[1]);
}
let searchNo = 0;
/** Local matches appear at once; online matches join them when they arrive. */
function suggest(q, box, choose) {
  clearTimeout(suggest.t); const mine = ++searchNo; q = q.trim();
  if (q.length < 2) { box.hidden = true; return; }
  const local = localSearch(q);
  const paint = (extra, state) => {
    if (mine !== searchNo) return;
    const seen = [], list = [...local, ...extra].filter(p => !seen.some(s => s.name.toLowerCase() === p.name.toLowerCase() && haversine(s, p) < 1500) && seen.push(p));
    box.replaceChildren(...list.map(p => h('li', {}, h('button', { type: 'button', cls: 'hit-row', onclick: () => { ++searchNo; box.hidden = true; choose(p); } }, h('b', {}, p.name), h('div', { cls: 'fine' }, [p.kind, p.detail].filter(Boolean).join(', '))))),
      h('li', {}, state === 'wait' ? h('p', { cls: 'fine' }, 'Searching…') : [!list.length && !state && h('p', { cls: 'fine' }, 'No quick match.'), state && h('p', { cls: 'fine' }, state), h('button', { type: 'button', cls: 'linkbtn hit-row', onclick: () => { paint(extra, 'wait'); fullSearch(q).then(r => paint([...extra, ...r], r.length ? 'Added OpenStreetMap results.' : 'Nothing more found. Try a nearby landmark.'), e => paint(extra, e.message)); } }, 'Search all of Bengaluru for this')].filter(Boolean)));
    box.hidden = false;
  };
  paint([], 'wait');
  suggest.t = setTimeout(() => quickSearch(q).then(r => paint(r), () => paint([])), 350);
}
function buildSearch() {
  const input = $('q'), box = $('q-results');
  const choose = (p) => { stopTour(); input.value = p.name; input.blur(); p.sid ? openSociety(p.sid) : p.slug ? openArea(areas.find((a) => a.slug === p.slug)) : openPlace(p); };
  input.oninput = () => suggest(input.value, box, choose);
  input.onfocus = () => { if (input.value.trim().length > 1) suggest(input.value, box, choose); };
  for (const [i, b] of [[input, box], [$('work-q'), $('work-hits')]]) {
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); b.querySelector('button')?.click(); } if (e.key === 'Escape') b.hidden = true; if (e.key === 'ArrowDown') { e.preventDefault(); b.querySelector('button')?.focus(); } });
    b.addEventListener('keydown', (e) => { const all = [...b.querySelectorAll('button')], n = all.indexOf(document.activeElement); if (e.key === 'ArrowDown') { e.preventDefault(); all[n + 1]?.focus(); } if (e.key === 'ArrowUp') { e.preventDefault(); (all[n - 1] ?? i).focus(); } if (e.key === 'Escape') { b.hidden = true; i.focus(); } });
  }
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) { box.hidden = true; $('work-hits').hidden = true; } });
  addEventListener('keydown', (e) => { if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) { e.preventDefault(); input.focus(); } });
}

// ---------- phone: one bottom sheet, two tabs (search | society) ----------
function showMobile(tab) {
  document.body.classList.toggle('m-society', tab === 'society');
  document.body.classList.remove('m-collapsed');
  document.querySelectorAll('#mtabs [data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
  $('mt-society').disabled = !selected && tab !== 'society';
}

function buildMobile() {
  document.querySelectorAll('#mtabs [data-t]').forEach((b) => (b.onclick = () => showMobile(b.dataset.t)));
  const collapse = () => {
    const c = document.body.classList.toggle('m-collapsed');
    $('m-collapse').textContent = c ? '⌃' : '⌄';
    $('btn-mhide').textContent = c ? 'Show panel' : 'Hide panel';
  };
  $('m-collapse').onclick = collapse;
  $('btn-mhide').onclick = collapse;
}

// ---------- first visit: point out the 2D / 3D switch ----------
function hintTilt() {
  if (store.get('ff-tilt-seen', false)) return;
  const b = $('ctl-tilt');
  b.classList.add('pulse');
  b.dataset.tip = 'Flat map or 3D';
  const done = () => { b.classList.remove('pulse'); store.set('ff-tilt-seen', true); };
  b.addEventListener('click', done, { once: true });
  setTimeout(done, 15000);
}

// ---------- my list ----------
// ---------- my list ----------
function saveList() {
  store.set('ff-list', myList);
  if (crit.only) { crit.only = [...myList]; applyFilters(); }
}

function buildList() {
  $('f-only').onchange = () => {
    if ($('f-only').checked && !myList.length) { $('f-only').checked = false; toast('Your list is empty. Star a society or paste names first.'); return; }
    crit.only = $('f-only').checked ? [...myList] : null;
    applyFilters();
  };
  $('btn-paste').onclick = () => { $('paste').hidden = false; $('paste-result').textContent = ''; $('paste-text').focus(); };
  $('paste-cancel').onclick = () => ($('paste').hidden = true);
  $('paste-clear').onclick = () => { myList = []; saveList(); crit.only = null; redrawFilters(); applyFilters(); $('paste-result').textContent = 'List cleared.'; };
  $('paste-add').onclick = () => {
    const names = $('paste-text').value.split(/[\n,;]+/).map((t) => t.trim()).filter(Boolean);
    const found = [], missed = [];
    for (const n of names) {
      const hit = searchSocieties(societies, n, 1)[0];
      if (hit) { if (!myList.includes(hit.id)) myList.push(hit.id); found.push(`${n} → ${hit.name}`); } else missed.push(n);
    }
    saveList();
    crit.only = myList.length ? [...myList] : null;
    redrawFilters();
    applyFilters();
    $('paste-result').innerHTML = `${found.length ? `<b>Added ${found.length}:</b> ${found.map(esc).join(' · ')}` : ''}${missed.length ? `<br><b>Not found:</b> ${missed.map(esc).join(', ')}` : ''}`;
    if (map && myList.length) {
      const pts = myList.map((id) => byId.get(id));
      const b = pts.reduce((bb, s) => bb.extend([s.lng, s.lat]), new maplibregl.LngLatBounds([pts[0].lng, pts[0].lat], [pts[0].lng, pts[0].lat]));
      map.fitBounds(b, { padding: { top: 80, bottom: 80, left: mobile ? 40 : 380, right: mobile ? 40 : 460 }, maxZoom: 15, bearing: 0 });
    }
  };
  $('btn-share').onclick = async () => {
    if (!myList.length) { toast('Your list is empty.'); return; }
    const url = `${location.origin}${location.pathname}?list=${myList.join(',')}`;
    try { await navigator.clipboard.writeText(url); toast('Link to your list copied.'); } catch { prompt('Copy this link', url); }
  };
  if (params.get('list') && myList.length) crit.only = [...myList];
}

function toast(msg) {
  $('toast').textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($('toast').hidden = true), 4500);
}

function exportResults() {
  const cols = ['name', 'locality', 'verdict', 'type', 'rent_from', 'rent_is_area_estimate', 'commute_min', 'location_score', 'buildings', 'floors', 'acres', 'metro_m', 'amenities', 'lat', 'lng'];
  const q = (v) => { let s = String(v ?? ''); if (/^[=+@-]/.test(s) && Number.isNaN(+s)) s = "'" + s; return `"${s.replaceAll('"', '""')}"`; };
  const rows = ranked().map((s) => { const p = priceFor(s, crit.bhk), c = commuteOf(s, crit); return [s.name, s.locality, states.get(s.id), s.kind, p?.value, p?.estimated, c && Math.round(c), s.score, s.towers, s.floors, s.acres, s.nearby.metro?.m, s.amenities.join('; '), s.lat, s.lng]; });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['\ufeff' + [cols, ...rows].map((r) => r.map(q).join(',')).join('\n')], { type: 'text/csv' })), download: 'bengaluru-societies.csv' });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); toast(`Downloaded ${rows.length} societies.`);
}

// ---------- map buttons and theme ----------
// ---------- map buttons and theme ----------
let is3d = true, youMarker = null;
const SUN = '<svg viewBox="0 0 24 24" width="16" height="16"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" stroke="currentColor" stroke-width="1.8"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
function setBase(mode) {
  baseMode = mode;
  store.set('ff-base', mode);
  document.body.dataset.base = mode;
  if (map?.getLayer?.('st-bg')) setBaseMode(map, mode);
  document.querySelectorAll('#layers button[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('btn-theme').innerHTML = mode === 'light' ? MOON : SUN;
  $('btn-theme').title = mode === 'light' ? 'Dark mode' : 'Light mode';
  const q = new URLSearchParams(location.search);
  mode === 'streets' ? q.delete('map') : q.set('map', mode);
  history.replaceState(null, '', q.toString() ? `?${q}` : location.pathname);
}

function buildControls() {
  $('ctl-in').onclick = () => map?.zoomIn();
  $('ctl-out').onclick = () => map?.zoomOut();
  $('ctl-tilt').onclick = () => { is3d = !is3d; $('ctl-tilt').textContent = is3d ? '2D' : '3D'; map?.easeTo({ pitch: is3d ? 50 : 0, duration: 800 }); };
  $('ctl-home').onclick = () => { closeCard(); map?.flyTo({ ...OVERVIEW, pitch: is3d ? OVERVIEW.pitch : 0, duration: 2000 }); };
  $('ctl-locate').onclick = () => {
    if (!navigator.geolocation) return;
    $('ctl-locate').classList.add('busy');
    navigator.geolocation.getCurrentPosition((p) => {
      $('ctl-locate').classList.remove('busy');
      const at = [p.coords.longitude, p.coords.latitude];
      if (!youMarker) { const el = document.createElement('div'); el.className = 'you'; youMarker = new maplibregl.Marker({ element: el }); }
      youMarker.setLngLat(at).addTo(map);
      map.flyTo({ center: at, zoom: 15, bearing: 0, duration: 2000 });
    }, () => { $('ctl-locate').classList.remove('busy'); toast('Could not get your location.'); }, { enableHighAccuracy: true, timeout: 10000 });
  };
  $('layers-btn').onclick = () => $('layers').classList.toggle('open');
  document.querySelectorAll('#layers button[data-mode]').forEach((b) => (b.onclick = () => { setBase(b.dataset.mode); $('layers').classList.remove('open'); }));
  $('btn-theme').onclick = () => setBase(baseMode === 'light' ? 'streets' : 'light');
  for (const k of ['glow', 'bounds', 'labels']) {
    const box = $(`hl-${k}`);
    box.checked = highlights[k];
    box.onchange = () => { highlights[k] = box.checked; store.set('ff-highlights', highlights); if (map) setHighlights(map, highlights); };
  }
  setBase(baseMode);
}

function buildOnboarding() {
  const steps = [
    ['Every mapped society in Bengaluru', `${societies.length.toLocaleString()} apartment complexes and villa communities, with rents, what is nearby and links to live listings.`],
    ['Start with rent and work', 'Set your rent, choose a size, then add your office or college. Societies that miss your limits go dark.'],
    ['How to read the map', '<span class="lg match"></span> Bright: known to fit.<br><span class="lg probable"></span> Amber: likely fits, going by its area’s rent.<br><span class="lg unknown"></span> Grey: something you asked for isn’t recorded.<br>Dark: doesn’t fit.'],
    ['Look around, then save flats', 'Search any place, or click empty map, to see shops, hospitals and metro around it. When you find a flat on a rental site, paste its text into My flats.'],
  ];
  let i = 0;
  const show = () => { $('ob-steps').innerHTML = steps.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join(''); $('ob-body').innerHTML = `<h3>${steps[i][0]}</h3><p>${steps[i][1]}</p>`; $('ob-back').hidden = i === 0; $('ob-next').textContent = i === steps.length - 1 ? 'Start exploring' : 'Next'; };
  const done = () => { $('onboard').hidden = true; store.set('ff-onboarded', true); };
  $('ob-next').onclick = () => (i === steps.length - 1 ? done() : (i++, show())); $('ob-back').onclick = () => { i = Math.max(0, i - 1); show(); }; $('ob-skip').onclick = done;
  $('btn-guide').onclick = () => { i = 0; show(); $('onboard').hidden = false; };
  if (!store.get('ff-onboarded', false) && !params.has('nointro') && !params.has('open')) { show(); $('onboard').hidden = false; }
}

// ---------- tour ----------
let touring = false;
function stopTour() {
  if (!touring) return;
  touring = false;
  clearTimeout(tourTimer);
  map?.stop();
  $('btn-tour').textContent = 'Tour';
  $('btn-tour').classList.remove('live');
}

function tour() {
  if (touring) { stopTour(); return; }
  const list = ranked().slice(0, 10);
  if (!list.length) { toast('No matches to tour. Loosen your filters.'); return; }
  touring = true;
  $('btn-tour').textContent = 'Stop tour';
  $('btn-tour').classList.add('live');
  let i = 0;
  const next = () => {
    if (!touring) return;
    if (i >= list.length) { stopTour(); closeCard(); map.flyTo({ ...OVERVIEW, pitch: is3d ? OVERVIEW.pitch : 0, duration: 4000 }); return; }
    openSociety(list[i++].id);
    tourTimer = setTimeout(next, 7000);
  };
  next();
}
addEventListener('keydown', (e) => { if (e.key === 'Escape') stopTour(); });

boot();
