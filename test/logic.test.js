import test from 'node:test';
import assert from 'node:assert/strict';
import { parseListing, checkFlat, scoreArea, rentFor, haversine, inrShort } from '../public/logic.js';
import { parseCsv, parseCommunity, categoryOf, normName } from '../lib/parse.js';

test('pasted owner ad', () => {
  const f = parseListing('2 BHK semi-furnished flat in HSR Sector 2, gated. Rent: ₹32,000 + 3,000 maintenance. Deposit 1.5 lakh. 1,150 sqft, covered parking, no brokerage. Family only. Call 98450 12345');
  assert.deepEqual(f, { bhk: '2', maintenance: 3000, rent: 32000, deposit: 150000, sqft: 1150, furnishing: 'semi', tenant: 'family', noBrokerage: true, gated: true, parking: true, contact: '98450 12345' });
});
test('pasted short message', () => {
  const f = parseListing('1BHK 18k/month unfurnished, 3 months deposit, bachelors allowed, no parking, no pets https://x.in/a 12.9352,77.6245');
  assert.equal(f.bhk, '1'); assert.equal(f.rent, 18000); assert.equal(f.deposit, 54000); assert.equal(f.furnishing, 'none');
  assert.equal(f.tenant, 'anyone'); assert.equal(f.parking, false); assert.equal(f.pets, false); assert.equal(f.lat, 12.9352); assert.equal(f.url, 'https://x.in/a');
});
test('listing-page style and text with nothing useful', () => {
  const f = parseListing('3 BHK Flat for Rent ₹55,000 Deposit ₹2,00,000 Maintenance: ₹4,500 Fully Furnished');
  assert.equal(f.rent, 55000); assert.equal(f.deposit, 200000); assert.equal(f.maintenance, 4500); assert.equal(f.furnishing, 'full');
  assert.deepEqual(parseListing('hello there'), {});
});
test('flat filters: budget counts maintenance, unknowns are kept and flagged', () => {
  const f = { bhk: '2', rent: 30000, maintenance: 4000, deposit: 300000 };
  assert.deepEqual(checkFlat(f, { bhk: '2', budget: 33000 }).no, ['rent with maintenance']);
  assert.deepEqual(checkFlat(f, { budget: 34000, depositMonths: 3 }).no, ['deposit']);
  const r = checkFlat(f, { budget: 34000, features: ['pets'] });
  assert.equal(r.pass, true); assert.deepEqual(r.ask, ['pets allowed']);
  assert.equal(checkFlat({ ...f, pets: false }, { features: ['pets'] }).pass, false);
  assert.equal(checkFlat({ ...f, tenant: 'family' }, { tenant: 'bachelor' }).pass, false);
});
test('rent basis and score', () => {
  const a = { asking: { 2: { median: 95000, n: 4 }, 3: { median: 125000, n: 8 }, 4: { median: 9, n: 3 } }, paid: { 2: { median: 35000, n: 144 }, 3: { median: 75500 } } };
  assert.equal(rentFor(a, '2').basis, 'paid'); assert.equal(rentFor(a, '3').value, 125000); assert.equal(rentFor(a, '4').basis, 'asking'); assert.equal(rentFor(a, '1'), null);
  const w = { rent: 1, commute: 1, metro: 1, essentials: 1 };
  assert.equal(scoreArea({ rent: 30000, budget: 30000, maxCommute: 45 }, w).score, 50);
  assert.equal(scoreArea({ budget: 30000, maxCommute: 45 }, w).score, null);
  assert.equal(scoreArea({ rent: 18000, budget: 30000, metroKm: .3, essentials: 1, commute: 0, maxCommute: 45 }, w).score, 100);
});
test('source parsers', () => {
  assert.deepEqual(parseCsv('a,b\n"x, y",2\n,3'), [{ a: 'x, y', b: '2' }, { a: '', b: '3' }]);
  const c = parseCommunity('(live, updated 2026-11-28)\n- Hebbal — ₹22,000/mo (31 reports) — https://bengaluru.rent/hebbal\n- Suncity (Bellandur) — 2BHK ₹51,000 · 3BHK ₹73,000 (6 reports) — https://bengaluru.rent/society/suncity\n- https://x — 1 BHK for rent in Hebbal (median ₹10,000)');
  assert.deepEqual(c.areas, [{ area: 'Hebbal', bhk: '1', median: 10000 }, { area: 'Hebbal', bhk: '2', median: 22000, n: 31 }]);
  assert.deepEqual(c.societies[0].paid, { 2: 51000, 3: 73000 }); assert.equal(c.asOf, '2026-11-28');
  assert.equal(categoryOf({ railway: 'station', station: 'subway' }), 'metro'); assert.equal(categoryOf({ shop: 'books' }), null);
  assert.equal(normName('Marathalli'), normName('Marathahalli'));
  assert.ok(Math.abs(haversine({ lat: 12.93, lng: 77.62 }, { lat: 12.98, lng: 77.75 }) - 15150) < 200);
  assert.equal(inrShort(150000), '₹1.5L');
});
