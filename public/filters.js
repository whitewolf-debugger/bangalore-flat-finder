// Pure filter logic, adapted from kairothq/flat-finder. A society is:
//   match     known to fit
//   probable  fits going by the rent of its area, since nobody has reported this society's own rent
//   unknown   something you asked for isn't recorded, so it is neither a pass nor a fail
//   no        does not fit
import { haversine } from './logic.js';

export const RANK = { match: 3, probable: 2, unknown: 1, no: 0 };
export const DEFAULT_CRITERIA = {
  kinds: ['apartment', 'villa'], bhk: [], minRent: null, maxRent: null, near: [], amenities: [],
  maxCommute: null, traffic: 2.8, around: null, q: '', only: null,
};
export const NEAR = {
  metro: { label: 'Metro', m: 1500 }, bus: { label: 'Bus stop', m: 500 }, grocery: { label: 'Groceries', m: 700 }, pharmacy: { label: 'Pharmacy', m: 1000 },
  hospital: { label: 'Hospital', m: 2000 }, park: { label: 'Park', m: 700 }, school: { label: 'School', m: 1500 }, food: { label: 'Restaurants', m: 700 },
  gym: { label: 'Gym', m: 1500 }, mall: { label: 'Mall', m: 3000 },
};
const norm = (t) => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Cheapest monthly rent for the chosen sizes: the society's own reported rent first, its area's rent otherwise. */
export function priceFor(s, bhk = []) {
  let best = null;
  for (const [b, p] of Object.entries(s.prices || {})) {
    if (bhk.length && !bhk.includes(+b)) continue;
    const value = p.rent?.median ?? p.rent_est?.value;
    if (value && (!best || value < best.value)) best = { value, estimated: !p.rent, bhk: +b, basis: p.rent ? 'reported by tenants here' : p.rent_est.basis };
  }
  return best;
}

/** Peak-hour minutes to the farther of your workplaces, or null. */
export function commuteOf(s, c) {
  const mins = Object.values(s.commute ?? {}).filter((m) => m != null);
  return mins.length ? Math.max(...mins) * c.traffic : null;
}

export function matchSociety(s, c) {
  if (c.only && !c.only.includes(s.id)) return 'no';
  if (c.q) {
    const hay = `${norm(s.name)} ${norm(s.developer)} ${norm(s.locality)}`;
    if (!norm(c.q).split(' ').every((w) => hay.includes(w))) return 'no';
  }
  if (c.kinds.length && !c.kinds.includes(s.kind)) return 'no';
  if (c.around && haversine(s, c.around) > c.around.m) return 'no';
  for (const k of c.near) if ((s.nearby?.[k]?.m ?? Infinity) > NEAR[k].m) return 'no';
  const commute = commuteOf(s, c);
  if (c.maxCommute && commute != null && commute > c.maxCommute) return 'no';
  let verdict = 'match';
  if (c.bhk.length || c.minRent || c.maxRent) {
    // With several sizes chosen, any one size inside the budget is enough.
    const sizes = c.bhk.length ? c.bhk : [1, 2, 3, 4];
    const found = sizes.map((b) => priceFor(s, [b])).filter(Boolean);
    const ok = found.filter((p) => !(c.maxRent && p.value > c.maxRent) && !(c.minRent && p.value < c.minRent));
    if (!found.length) verdict = 'unknown';
    else if (!ok.length) return 'no';
    else if (ok.every((p) => p.estimated)) verdict = 'probable';
  }
  // The map lists what people have drawn, so a missing amenity means "not recorded", not "absent".
  if (c.amenities.some((a) => !s.amenities.includes(a))) verdict = 'unknown';
  return verdict;
}

/** Which of your filters rule a society out, or can't be checked for it. */
export function reasons(s, c) {
  const D = DEFAULT_CRITERIA, one = (o) => matchSociety(s, { ...D, traffic: c.traffic, ...o });
  const tests = [
    ['type', { kinds: c.kinds }], ['rent', { bhk: c.bhk, minRent: c.minRent, maxRent: c.maxRent }], ['commute', { maxCommute: c.maxCommute }],
    ['distance from the chosen place', { around: c.around }], ['not on your list', { only: c.only }],
    ...c.near.map((k) => [`${NEAR[k].label.toLowerCase()} too far`, { near: [k] }]), ...c.amenities.map((a) => [a.toLowerCase(), { amenities: [a] }]),
  ].map(([label, o]) => [label, one(o)]);
  return { no: tests.filter((t) => t[1] === 'no').map((t) => t[0]), unknown: tests.filter((t) => t[1] === 'unknown').map((t) => t[0]) };
}

export function formatINR(r) {
  if (r == null) return '';
  if (r >= 1e5) return `₹${(r / 1e5).toFixed(2).replace(/\.?0+$/, '')} L`;
  return `₹${(r / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}
