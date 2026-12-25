const A = { hospital: 'hospital', clinic: 'clinic', doctors: 'clinic', pharmacy: 'pharmacy', restaurant: 'food', cafe: 'food', fast_food: 'food',
  bank: 'bank', atm: 'bank', school: 'school', kindergarten: 'school', college: 'college', university: 'college', fuel: 'fuel', charging_station: 'fuel',
  police: 'police', marketplace: 'grocery', bus_station: 'bus', place_of_worship: 'worship', cinema: 'mall' };
const S = { supermarket: 'grocery', convenience: 'grocery', greengrocer: 'grocery', general: 'grocery', department_store: 'grocery', mall: 'mall',
  laundry: 'laundry', dry_cleaning: 'laundry', chemist: 'pharmacy' };
const L = { park: 'park', playground: 'park', fitness_centre: 'gym', sports_centre: 'gym' };

export const categoryOf = t => {
  if (t.railway === 'station') return t.station === 'subway' || /metro/i.test(t.network ?? '') ? 'metro' : 'train';
  if (t.highway === 'bus_stop') return 'bus';
  return A[t.amenity] ?? S[t.shop] ?? L[t.leisure] ?? null;
};

export function parseCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/).map(l =>
    [...(',' + l).matchAll(/,(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(m => (m[1]?.replaceAll('""', '"') ?? m[2]).trim()));
  return lines.map(c => Object.fromEntries(head.map((h, i) => [h, c[i] ?? ''])));
}

const ALIAS = { marathalli: 'marathahalli', indiranager: 'indiranagar', krpura: 'krpuram', krishnarajapuram: 'krpuram', krishnarajapura: 'krpuram',
  malleswaram: 'malleshwaram', ulsoor: 'halasuru', jayaprakashnagar: 'jpnagar', btmlayout: 'btm', hsrlayout: 'hsr', rabindranathtagorenagar: 'rtnagar' };
export const normName = s => {
  const k = String(s).toLowerCase().normalize('NFKD').replace(/\b(apartments?|bengaluru|bangalore)\b/g, '').replace(/[^a-z0-9]/g, '');
  return ALIAS[k] ?? k;
};
export const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const inr = s => +s.replace(/[^\d]/g, '');
export function parseCommunity(txt) {
  const areas = new Map(), societies = [];
  for (const m of txt.matchAll(/— (\d) BHK for rent in (.+?) \(median ₹([\d,]+)\)/g))
    areas.set(m[2] + m[1], { area: m[2], bhk: m[1], median: inr(m[3]) });
  for (const m of txt.matchAll(/^- (.+?) — ₹([\d,]+)\/mo \((\d+) reports\)/gm))
    areas.set(m[1] + '2', { area: m[1], bhk: '2', median: inr(m[2]), n: +m[3] });
  for (const m of txt.matchAll(/^- (.+?) — ((?:\dBHK ₹[\d,]+(?: · )?)+) \((\d+) reports\) — (https:\/\/bengaluru\.rent\/society\/[\w-]+)/gm))
    societies.push({ name: m[1].replace(/ \([^)]*\)$/, ''), n: +m[3], url: m[4],
      paid: Object.fromEntries([...m[2].matchAll(/(\d)BHK ₹([\d,]+)/g)].map(x => [x[1], inr(x[2])])) });
  return { areas: [...areas.values()], societies, asOf: txt.match(/updated (\d{4}-\d\d-\d\d)/)?.[1] ?? null };
}

export function haversine(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
