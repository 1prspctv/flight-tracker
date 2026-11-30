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

async function route(q) {
  const cs = String(q.callsign || '').trim().toUpperCase(), la = num(q.lat, -90, 90), lo = num(q.lon, -180, 180);
  if (!/^[A-Z0-9]{2,8}$/.test(cs) || la == null || lo == null) return { status: 400, body: { error: 'callsign, lat and lon are required' } };
  try {
    const j = await getJSON('https://api.adsb.lol/api/0/routeset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planes: [{ callsign: cs, lat: la, lng: lo }] }) });
    return { status: 200, body: Array.isArray(j) ? j : [] };
  } catch (e) { return { status: 502, body: { error: e.message } }; }
}

module.exports = async function relay(q) {
  return q.kind === 'route' ? route(q) : aircraft(q);
};
