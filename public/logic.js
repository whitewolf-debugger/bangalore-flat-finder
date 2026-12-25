// Pure decision logic, shared by the page and the tests.
export function haversine(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
// Straight line × 1.3 for real streets, at 80 m a minute.
export const walkMin = m => Math.max(1, Math.round(m * 1.3 / 80));

export const inr = n => n == null ? '–' : '₹' + Math.round(n).toLocaleString('en-IN');
export const inrShort = n => n == null ? '–' : n >= 1e5 ? '₹' + +(n / 1e5).toFixed(2) + 'L' : '₹' + +(n / 1000).toFixed(1) + 'k';

// Asking rent is what a new tenant faces, so it wins when enough flats back it.
export function rentFor(area, bhk) {
  const ask = area.asking[bhk], paid = area.paid[bhk];
  if (ask && (ask.n >= 5 || !paid)) return { value: ask.median, basis: 'asking', n: ask.n };
  if (paid) return { value: paid.median, basis: 'paid', n: paid.n ?? null };
  return null;
}

const clamp = x => Math.max(0, Math.min(100, x));
/** 0–100 fit. Parts without data are left out, never guessed. */
export function scoreArea({ rent, budget, commute, maxCommute, metroKm, essentials }, w) {
  const parts = {
    rent: rent == null ? null : clamp(100 - 125 * (rent / budget - 0.6)),   // 60% of budget → 100, on budget → 50
    commute: commute == null ? null : clamp(100 - 50 * commute / maxCommute), // at your limit → 50
    metro: metroKm == null ? null : clamp(100 - (metroKm - 0.5) * 22),        // 500 m → 100, 5 km → 0
    essentials: essentials == null ? null : clamp(essentials * 100),
  };
  let sum = 0, tot = 0;
  for (const k in parts) if (parts[k] != null && w[k] > 0) { sum += parts[k] * w[k]; tot += w[k]; }
  return { score: tot ? Math.round(sum / tot) : null, parts };
}

/** Flat filters. Unknown details never hide a flat; they come back as questions to ask. */
export function checkFlat(f, q) {
  const ask = [], no = [];
  const test = (on, known, ok, label) => { if (!on) return; if (!known) ask.push(label); else if (!ok) no.push(label); };
  test(q.bhk, !!f.bhk, f.bhk === q.bhk, 'size');
  test(q.budget, f.rent > 0, f.rent + (f.maintenance || 0) <= q.budget, 'rent with maintenance');
  test(q.depositMonths, f.deposit != null && f.rent > 0, f.deposit <= q.depositMonths * f.rent, 'deposit');
  test(q.furnishing, !!f.furnishing, f.furnishing === q.furnishing, 'furnishing');
  test(q.tenant, !!f.tenant, f.tenant === 'anyone' || f.tenant === q.tenant, 'who they rent to');
  test(q.moveIn, !!f.available, f.available <= q.moveIn, 'move-in date');
  test(q.minSqft, !!f.sqft, f.sqft >= q.minSqft, 'floor area');
  for (const [k, label] of FEATURES) test(q.features?.includes(k), typeof f[k] === 'boolean', f[k], label);
  return { pass: !no.length, no, ask };
}
export const FEATURES = [['noBrokerage', 'no brokerage'], ['gated', 'gated society'], ['parking', 'parking'], ['lift', 'lift'],
  ['powerBackup', 'power backup'], ['water', '24×7 water'], ['pets', 'pets allowed'], ['nonVeg', 'non-veg allowed'], ['balcony', 'balcony']];

export const moveInCost = f => (f.deposit || 0) + (f.brokerage || 0) + (f.rent || 0) + (f.maintenance || 0);

const money = (num, unit) => {
  const n = parseFloat(num.replaceAll(',', ''));
  return Math.round(/^l/i.test(unit ?? '') ? n * 1e5 : /^k/i.test(unit ?? '') ? n * 1000 : n);
};
/** Pulls what it can out of a pasted listing, ad or WhatsApp message. */
export function parseListing(text) {
  const t = text.replace(/\s+/g, ' '), out = {};
  const amt = String.raw`(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(lakhs?|lacs?|l\b|k\b)?`;
  const label = String.raw`\s*(?:amount|charges?|per month|is|of)?\s*[:=\-–]?\s*`;
  const find = (...res) => { for (const r of res) { const m = t.match(new RegExp(r, 'i')); if (m) return money(m[1], m[2]); } };
  const set = (k, v) => { if (v != null && v !== '' && !Number.isNaN(v)) out[k] = v; };

  const b = t.match(/(\d)(?:\.5)?\s*-?\s*(bhk|rk|bed(?:room)?s?)\b/i);
  if (b) out.bhk = /rk/i.test(b[2]) ? '1RK' : String(Math.min(4, +b[1]));
  const months = t.match(/(?:deposit|advance)\D{0,12}(\d{1,2})\s*months?|(\d{1,2})\s*months?'?\s*(?:rent\s*)?(?:as\s*)?(?:security\s*)?(?:deposit|advance)/i);
  set('maintenance', find(`maint(?:enance|\\.)?${label}${amt}`, `\\+\\s*${amt}\\s*(?:for\\s*)?maint`));
  set('rent', find(`\\brent(?!al|ed|ing)${label}(?:₹|rs\\.?|inr)?\\s*(\\d[\\d,]{3,}|\\d+(?:\\.\\d+)?(?=\\s*(?:k|l)))\\s*(lakhs?|lacs?|l\\b|k\\b)?`,
    `${amt}\\s*(?:/|per|p\\.?)\\s*(?:-\\s*)?m(?:onth|o|\\b)`, `(?:₹|rs\\.?|inr)\\s*(\\d[\\d,]{3,}|\\d+(?:\\.\\d+)?(?=\\s*k))\\s*(k\\b)?`));
  if (months) { if (out.rent) out.deposit = +(months[1] ?? months[2]) * out.rent; }
  else set('deposit', find(`(?:deposit|advance)${label}${amt}`, `${amt}\\s*(?:security\\s*)?(?:deposit|advance)`));
  const sq = t.match(/([\d,]{3,6})\s*(?:sq\.?\s*(?:ft|feet)|sqft|sft)/i); if (sq) set('sqft', +sq[1].replaceAll(',', ''));
  if (/semi[\s-]*furnished/i.test(t)) out.furnishing = 'semi';
  else if (/un[\s-]*furnished/i.test(t)) out.furnishing = 'none';
  else if (/furnished/i.test(t)) out.furnishing = 'full';
  if (/famil(?:y|ies) only|only (?:for )?famil/i.test(t)) out.tenant = 'family';
  else if (/bachelors? only|only (?:for )?bachelor/i.test(t)) out.tenant = 'bachelor';
  else if (/bachelors?[^.]{0,20}(?:allowed|ok|welcome|friendly)|anyone|family\s*(?:\/|or|and|&)\s*bachelor/i.test(t)) out.tenant = 'anyone';
  const yes = (k, re, not) => { if (not?.test(t)) out[k] = false; else if (re.test(t)) out[k] = true; };
  yes('noBrokerage', /no brokerage|zero brokerage|without broker|direct(?:ly)? (?:from )?owner|owner direct/i);
  yes('gated', /gated/i); yes('lift', /\blift\b|elevator/i, /no lift/i);
  yes('parking', /parking/i, /no (?:\w+ )?parking/i); yes('powerBackup', /power ?back ?up|generator/i, /no power ?back/i);
  yes('water', /24\s*[x×*/]?\s*7 water|24 hours? water|kaveri|cauvery/i); yes('balcony', /balcon/i, /no balcon/i);
  yes('pets', /pets? (?:are )?(?:allowed|ok|welcome|friendly)|pet[- ]friendly/i, /no pets|pets not/i);
  yes('nonVeg', /non[- ]?veg(?:etarian)? (?:is )?(?:allowed|ok)/i, /(?:only|pure|strictly) veg|veg(?:etarians?)? only|no non[- ]?veg|non[- ]?veg not/i);
  const url = text.match(/https?:\/\/[^\s<>"']+/); if (url) out.url = url[0];
  const ph = text.match(/(?:\+?91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/); if (ph) out.contact = ph[0].trim();
  const ll = text.match(/(1[23]\.\d{3,})\s*,\s*(77\.\d{3,})/); if (ll) { out.lat = +ll[1]; out.lng = +ll[2]; }
  return out;
}
