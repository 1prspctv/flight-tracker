// Shared relay logic. The ADS-B feeds don't allow browser requests from other sites (no CORS),
// so the page asks this small server function, which fetches the feed and passes the JSON back.
// It only ever calls the fixed feed hosts below, with numeric coordinates, so it is not an open proxy.
const FEEDS = [
  { name: 'adsb.lol', url: (la, lo, r) => `https://api.adsb.lol/v2/point/${la}/${lo}/${r}` },
  { name: 'adsb.fi', url: (la, lo, r) => `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${r}` },
  { name: 'airplanes.live', url: (la, lo, r) => `https://api.airplanes.live/v2/point/${la}/${lo}/${r}` },
];
const num = (v, min, max) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; };

async function getJSON(url, init = {}) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), 8000);
  try {
    const r = await fetch(url, { ...init, signal: c.signal, headers: { 'User-Agent': 'overhead-flight-tracker', ...(init.headers || {}) } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function aircraft(q) {
  const la = num(q.lat, -90, 90), lo = num(q.lon, -180, 180), r = num(q.r, 1, 250);
  if (la == null || lo == null || r == null) return { status: 400, body: { error: 'lat, lon and r (1-250 nm) are required' } };
  const errors = [];
  for (const f of FEEDS) {
    try {
      const j = await getJSON(f.url(la.toFixed(4), lo.toFixed(4), Math.ceil(r)));
      const ac = j.ac || j.aircraft;
      if (!Array.isArray(ac)) throw new Error(j.error ? 'refused' : 'unexpected reply');
      return { status: 200, body: { src: f.name, now: j.now || Date.now(), ac } };
    } catch (e) { errors.push(f.name + ': ' + (e.name === 'AbortError' ? 'timed out' : e.message)); }
  }
  return { status: 502, body: { error: errors.join('; ') } };
}

// Route lookup: the legs a callsign is known to fly, so the page can pick the current leg.
// Many flight numbers fly several legs in a day (for example SWA1003 is KTPA-KBWI-KDTW), so a single
// "origin and destination" for the flight number is often wrong. This returns every leg, each with
// airport coordinates, and the page picks the one that fits the plane's position, heading and climb or descent.
// Sources (keyless): the Virtual Radar Server standing data on GitHub (multi-leg routes and airports),
// and adsbdb.com (one route per callsign, plus the airline name).
const VRS = 'https://raw.githubusercontent.com/vradarserver/standing-data/main';
const memo = new Map(); // url -> { at, p } : warm instances reuse files for 6 hours
function cachedText(url) {
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return hit.p;
  const p = (async () => {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), 8000);
    try {
      const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': 'overhead-flight-tracker' } });
      if (r.status === 404) return '';
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } finally { clearTimeout(t); }
  })();
  memo.set(url, { at: Date.now(), p });
  p.catch(() => memo.delete(url));
  if (memo.size > 300) memo.delete(memo.keys().next().value);
  return p;
}
function csvLine(line) { // handles quoted fields such as "Dewitt Field,Old Town Municipal Airport"
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out.map((x) => x.trim());
}
function findRow(text, key) {
  const i = text.indexOf('\n' + key + ',');
  if (i < 0) return null;
  const j = text.indexOf('\n', i + 1);
  return csvLine(text.slice(i + 1, j < 0 ? undefined : j).replace(/\r$/, ''));
}
async function vrsAirport(icao) {
  if (!/^[A-Z0-9]{3,4}$/.test(icao)) return null;
  const f = findRow(await cachedText(`${VRS}/airports/schema-01/${icao[0]}/${icao.slice(0, 2)}.csv`), icao);
  // Code,Name,ICAO,IATA,Location,CountryISO2,Latitude,Longitude,AltitudeFeet
  return f && { iata: f[3] || '', icao: f[2] || icao, name: f[1] || '', city: f[4] || '', country: f[5] || '', lat: Number(f[6]), lon: Number(f[7]) };
}
async function vrsStops(cs) {
  const al = cs.slice(0, 3);
  if (!/^[A-Z]{3}$/.test(al)) return null;
  const f = findRow(await cachedText(`${VRS}/routes/schema-01/${al[0]}/${al}-all.csv`), cs);
  // Callsign,Code,Number,AirlineCode,AirportCodes (KTPA-KBWI-KDTW)
  return f && f[4] ? f[4].split('-').filter(Boolean) : null;
}
const apt = (a) => a && {
  iata: a.iata_code || a.iata || '', icao: a.icao_code || a.icao || '', name: a.name || '',
  city: a.municipality || a.location || '', country: a.country_name || a.countryiso2 || a.country_iso_name || '',
  lat: Number(a.latitude ?? a.lat), lon: Number(a.longitude ?? a.lon),
};
async function route(q) {
  const cs = String(q.callsign || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,8}$/.test(cs)) return { status: 400, body: { error: 'callsign is required' } };
  const errors = []; let airline = null; const legs = []; const srcs = [];
  const [vrs, db] = await Promise.allSettled([
    (async () => {
      const stops = await vrsStops(cs);
      if (!stops || stops.length < 2) return null;
      const apts = await Promise.all(stops.map((c) => vrsAirport(c).catch(() => null)));
      return apts.map((a, i) => a || { iata: '', icao: stops[i], name: '', city: '', country: '', lat: NaN, lon: NaN });
    })(),
    getJSON(`https://api.adsbdb.com/v0/callsign/${cs}`).catch((e) => { if (e.message === 'HTTP 404') return null; throw e; }),
  ]);
  const f = db.status === 'fulfilled' && db.value && db.value.response && db.value.response.flightroute;
  if (db.status === 'rejected') errors.push('adsbdb: ' + db.reason.message);
  if (vrs.status === 'rejected') errors.push('vrs: ' + vrs.reason.message);
  const richer = new Map(); // adsbdb has fuller airport details; use them where the same airport appears
  if (f && f.origin && f.destination) {
    const o = apt(f.origin), d = apt(f.destination);
    [o, d].forEach((x) => x.icao && richer.set(x.icao, x));
    if (f.airline) airline = { name: f.airline.name || '', iata: f.airline.iata || '', icao: f.airline.icao || '' };
    legs.push({ origin: o, destination: d, src: 'adsbdb' }); srcs.push('adsbdb');
  }
  const stops = vrs.status === 'fulfilled' && vrs.value;
  if (stops) {
    const s = stops.map((x) => richer.get(x.icao) || x);
    for (let i = 0; i + 1 < s.length; i++) {
      if (!legs.some((l) => l.origin.icao === s[i].icao && l.destination.icao === s[i + 1].icao)) legs.push({ origin: s[i], destination: s[i + 1], src: 'vrs' });
    }
    srcs.push('vrs');
  }
  if (legs.length) return { status: 200, body: { src: srcs.join('+'), airline, stops: stops ? stops.map((x) => x.iata || x.icao) : null, legs } };
  return errors.length === 2 ? { status: 502, body: { error: errors.join('; ') } } : { status: 200, body: { none: true } };
}

module.exports = async function relay(q) {
  return q.kind === 'route' ? route(q) : aircraft(q);
};
