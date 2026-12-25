import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { matchSociety, priceFor, commuteOf, reasons, DEFAULT_CRITERIA } = await import('../public/filters.js');
const { searchSocieties } = await import('../public/search.js');

const soc = (o = {}) => ({ id: 'a', name: 'Lake View', developer: 'Sobha', locality: 'Bellandur', kind: 'apartment', lat: 12.93, lng: 77.67, amenities: ['Gym'], nearby: { metro: { m: 900 } }, prices: { 2: { rent_est: { value: 40000, basis: 'area' } }, 3: { rent: { median: 60000 } } }, ...o });
const c = (o = {}) => ({ ...DEFAULT_CRITERIA, ...o });

test('no filters: everything matches', () => assert.equal(matchSociety(soc(), c()), 'match'));
test('own rent is a match, area rent only probable, no data unknown', () => {
  assert.equal(matchSociety(soc(), c({ bhk: [3], maxRent: 65000 })), 'match');
  assert.equal(matchSociety(soc(), c({ bhk: [2], maxRent: 45000 })), 'probable');
  assert.equal(matchSociety(soc(), c({ bhk: [2], maxRent: 30000 })), 'no');
  assert.equal(matchSociety(soc(), c({ bhk: [2], minRent: 45000 })), 'no');
  assert.equal(matchSociety(soc(), c({ bhk: [1], maxRent: 30000 })), 'unknown');
  assert.equal(matchSociety(soc(), c({ bhk: [2, 3], maxRent: 45000 })), 'probable');
});
test('an unmapped amenity is unknown, a far metro is a no', () => {
  assert.equal(matchSociety(soc(), c({ amenities: ['Swimming pool'] })), 'unknown');
  assert.equal(matchSociety(soc(), c({ amenities: ['Swimming pool'], bhk: [2], maxRent: 45000 })), 'unknown');
  assert.equal(matchSociety(soc({ nearby: { metro: { m: 1600 } } }), c({ near: ['metro'] })), 'no');
  assert.equal(matchSociety(soc({ nearby: {} }), c({ near: ['metro'] })), 'no');
});
test('commute uses the farther workplace and the traffic multiplier', () => {
  const s = soc({ commute: { work: 10, work2: 20 } });
  assert.equal(commuteOf(s, c({ traffic: 2 })), 40);
  assert.equal(matchSociety(s, c({ traffic: 2, maxCommute: 39 })), 'no');
  assert.equal(matchSociety(s, c({ traffic: 2, maxCommute: 40 })), 'match');
});
test('radius, list and type filters', () => {
  assert.equal(matchSociety(soc(), c({ around: { lat: 12.93, lng: 77.70, m: 1000 } })), 'no');
  assert.equal(matchSociety(soc(), c({ only: ['b'] })), 'no');
  assert.equal(matchSociety(soc(), c({ kinds: ['villa'] })), 'no');
});
test('reasons name each failing or unrecorded filter', () => {
  assert.deepEqual(reasons(soc({ commute: { work: 30 } }), c({ traffic: 2, maxCommute: 50, bhk: [2], maxRent: 30000, amenities: ['Gym', 'Squash court'], near: ['metro'] })), { no: ['rent', 'commute'], unknown: ['squash court'] });
  assert.deepEqual(reasons(soc(), c()), { no: [], unknown: [] });
});
test('priceFor picks the cheapest chosen size', () => {
  assert.equal(priceFor(soc()).value, 40000);
  assert.equal(priceFor(soc(), [3]).estimated, false);
  assert.equal(priceFor(soc({ prices: {} })), null);
});
test('built data is sound: unique ids, inside Bengaluru, shapes belong to societies', () => {
  const d = JSON.parse(readFileSync(new URL('../data/bangalore.json', import.meta.url)));
  const g = JSON.parse(readFileSync(new URL('../data/bangalore-shapes.geojson', import.meta.url)));
  const ids = new Set(d.map((s) => s.id));
  assert.ok(d.length > 3000); assert.equal(ids.size, d.length);
  for (const s of d) {
    assert.ok(s.name && s.lat > 12.7 && s.lat < 13.3 && s.lng > 77.3 && s.lng < 77.9, s.name);
    assert.ok(s.score >= 0 && s.score <= 10, s.name);
    for (const p of Object.values(s.prices)) { const v = p.rent?.median ?? p.rent_est?.value; assert.ok(v >= 5000 && v <= 1000000, `${s.name} ${v}`); }
  }
  for (const f of g.features) assert.ok(ids.has(f.properties.sid));
  assert.equal(searchSocieties(d, 'sobha city', 1)[0].name, 'Sobha City');
});
test('area rents are present for most areas', () => {
  const { meta, areas } = JSON.parse(readFileSync(new URL('../data/areas.json', import.meta.url)));
  assert.ok(areas.length >= 30, `only ${areas.length} areas`);
  assert.ok(Date.parse(meta.refreshed));
});
