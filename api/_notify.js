// Flight alerts: when a plane comes within a set distance (0.1 to 5 miles) of one address, send a Telegram message.
// A scheduler calls /api/notify about once a minute (Vercel's free plan only runs its own cron once a day,
// so an outside scheduler such as cron-job.org does the calling). Each call:
//   1. gets the aircraft near the address from the same feeds the page uses,
//   2. finds airborne planes that are inside the radius now, or will pass inside it before the next call
//      (planes cross a 1-mile circle in well under a minute, so the straight-line path is checked too),
//   3. sends one alert per plane: a short-lived key in Upstash Redis remembers which planes were already sent,
//   4. stops at a set number of alerts per hour so a busy approach path doesn't flood the phone.
// Nothing is sent unless the call carries the secret (CRON_SECRET) and the Telegram bot is set up;
// otherwise it is a dry run that only reports what it would send.
const relay = require('./_relay');

const NM_PER_MI = 0.868976;
const LOOKAHEAD_S = 75; // a little over the scheduler's minute, so a plane crossing between two calls isn't missed
const toRad = (d) => (d * Math.PI) / 180;
function distNm(la1, lo1, la2, lo2) {
  const R = 3440.065, dl = toRad(la2 - la1), dn = toRad(lo2 - lo1);
  const a = Math.sin(dl / 2) ** 2 + Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function brg(la1, lo1, la2, lo2) {
  const y = Math.sin(toRad(lo2 - lo1)) * Math.cos(toRad(la2));
  const x = Math.cos(toRad(la1)) * Math.sin(toRad(la2)) - Math.sin(toRad(la1)) * Math.cos(toRad(la2)) * Math.cos(toRad(lo2 - lo1));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
const angDiff = (x, y) => { const d = Math.abs(((x - y) % 360 + 360) % 360); return d > 180 ? 360 - d : d; };
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (b) => COMPASS[Math.round(b / 45) % 8];

// Closest the plane gets to the address in the next LOOKAHEAD_S seconds, flying straight at its current speed.
// Flat-earth maths is fine at these distances (a few miles).
function closestAhead(p, home) {
  const kx = 60 * Math.cos(toRad(home.lat)), ky = 60; // nm per degree
  const x = (p.lon - home.lon) * kx, y = (p.lat - home.lat) * ky;
  const now = Math.hypot(x, y);
  if (!(p.gs > 0) || p.trk == null) return now;
  const v = p.gs / 3600, vx = v * Math.sin(toRad(p.trk)), vy = v * Math.cos(toRad(p.trk));
  const t = Math.max(0, Math.min(LOOKAHEAD_S, -(x * vx + y * vy) / (vx * vx + vy * vy)));
  return Math.hypot(x + vx * t, y + vy * t);
}

// Same current-leg picker as the page (see index.html), so the alert shows the leg the page would show.
const hasXY = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon);
function currentLeg(a, r) {
  if (!r || !r.legs) return null;
  let best = null;
  for (const l of r.legs.filter((l) => hasXY(l.origin) && hasXY(l.destination))) {
    const o = l.origin, d = l.destination, od = distNm(o.lat, o.lon, d.lat, d.lon), dO = distNm(o.lat, o.lon, a.lat, a.lon), dD = distNm(a.lat, a.lon, d.lat, d.lon);
    if (dO + dD > od * 1.3 + 150) continue;
    const near = a.alt == null ? Infinity : a.alt < 2000 ? 15 : a.alt < 6000 ? 45 : a.alt < 10000 ? 150 : Infinity;
    if (Math.min(dO, dD) > near) continue;
    let score = (dO + dD - od) / Math.max(od, 100);
    if (a.trk != null && dD > 25 && dO > 25) { const off = angDiff(a.trk, brg(a.lat, a.lon, d.lat, d.lon)); if (off > 110) continue; score += off / 180; }
    if (a.vr != null) { if (a.vr < -600 && dD < 150) score -= 0.15; if (a.vr > 600 && dO < 150) score -= 0.15; }
    if (!best || score < best.score) best = { leg: l, score };
  }
  return best && best.leg;
}

function norm(a) {
  const ground = a.alt_baro === 'ground';
  return {
    hex: String(a.hex || '').toLowerCase(), cs: String(a.flight || '').trim().toUpperCase(), reg: a.r || '', type: a.t || '',
    lat: a.lat, lon: a.lon, ground, alt: ground ? 0 : typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom,
    gs: a.gs, trk: a.track ?? a.true_heading, vr: a.baro_rate ?? a.geom_rate, age: a.seen_pos ?? a.seen ?? 0,
  };
}

// ---- settings -------------------------------------------------------------------------------------------
function settings(env) {
  const radiusMi = Math.round(Math.min(5, Math.max(0.1, Number(env.NOTIFY_RADIUS_MI) || 3)) * 10) / 10; // 0.1 to 5 miles, in 0.1-mile steps
  return {
    lat: Number(env.NOTIFY_LAT), lon: Number(env.NOTIFY_LON), address: (env.NOTIFY_ADDRESS || '').trim(),
    radiusMi,
    maxPerHour: Math.max(1, Number(env.NOTIFY_MAX_PER_HOUR) || 10),
    repeatMin: Math.max(10, Number(env.NOTIFY_REPEAT_MIN) || 30),
    secret: env.CRON_SECRET || '',
    redisUrl: env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || '',
    redisToken: env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || '',
    botToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
    chatId: String(env.TELEGRAM_CHAT_ID || '').trim(),
  };
}

// ---- Upstash Redis over its REST API (no package needed) ---------------------------------------------------
async function redis(cfg, ...cmd) {
  const r = await fetch(cfg.redisUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.redisToken, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('redis: ' + (j.error || 'HTTP ' + r.status));
  return j.result;
}

// Address to coordinates, once; kept in Redis (or memory) so the geocoder is asked only when the address changes.
const memGeo = new Map();
async function home(cfg) {
  if (Number.isFinite(cfg.lat) && Number.isFinite(cfg.lon)) return { lat: cfg.lat, lon: cfg.lon, label: cfg.address || `${cfg.lat}, ${cfg.lon}` };
  if (!cfg.address) throw new Error('Set NOTIFY_ADDRESS, or NOTIFY_LAT and NOTIFY_LON');
  const key = 'notify:geo:' + cfg.address.toLowerCase();
  if (memGeo.has(key)) return memGeo.get(key);
  if (cfg.redisUrl) { const hit = await redis(cfg, 'GET', key).catch(() => null); if (hit) { const g = JSON.parse(hit); memGeo.set(key, g); return g; } }
  const r = await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=' + encodeURIComponent(cfg.address), { headers: { 'User-Agent': 'overhead-flight-tracker' } });
  const j = r.ok ? await r.json() : [];
  if (!j[0]) throw new Error('Could not find the address in NOTIFY_ADDRESS');
  const g = { lat: Number(j[0].lat), lon: Number(j[0].lon), label: cfg.address };
  memGeo.set(key, g);
  if (cfg.redisUrl) await redis(cfg, 'SET', key, JSON.stringify(g)).catch(() => {});
  return g;
}

// ---- the message --------------------------------------------------------------------------------------------
const code = (p) => p.iata || p.icao;
// Airline callsigns use the 3-letter ICAO code (UAL794); people know the flight by the 2-letter IATA code (UA794).
function flightNumber(p, airline) {
  const m = /^([A-Z]{3})(\d[0-9A-Z]*)$/.exec(p.cs || '');
  if (m && airline && airline.iata && (!airline.icao || airline.icao === m[1])) return airline.iata + m[2];
  return p.cs || p.reg || p.hex.toUpperCase();
}
// The alert, one fact to a line so it reads at a glance on a lock screen.
function message(p, h, leg, airline, radiusMi) {
  const mi = distNm(h.lat, h.lon, p.lat, p.lon) / NM_PER_MI, aheadMi = closestAhead(p, h) / NM_PER_MI;
  let where = mi < 0.3 ? 'Right overhead' : `${mi.toFixed(1)} mi ${compass(brg(h.lat, h.lon, p.lat, p.lon))} of you`;
  if (mi > radiusMi) where += aheadMi < 0.3 ? ', about to pass overhead' : `, about to pass ${aheadMi.toFixed(1)} mi away`; // still outside, crossing before the next check
  const climb = p.vr == null ? '' : p.vr > 500 ? ', climbing' : p.vr < -500 ? ', descending' : '';
  if (p.alt != null) where += ` at ${Math.round(p.alt).toLocaleString('en-US')} ft${climb}`;
  const fn = flightNumber(p, airline), name = airline && airline.name;
  const lines = [
    `Plane within ${radiusMi} mi`,
    `Flight ${fn}${name ? ' (' + name + ')' : ''}${p.cs && p.cs !== fn ? ', callsign ' + p.cs : ''}`,
    leg ? `${code(leg.origin)} → ${code(leg.destination)}${leg.origin.city && leg.destination.city ? ` (${leg.origin.city} to ${leg.destination.city})` : ''}` : 'Departure and arrival unknown',
    `Speed ${p.gs != null ? Math.round(p.gs * 1.15078) + ' mph' : 'unknown'}, heading ${p.trk != null ? Math.round(p.trk) + '° ' + compass(p.trk) : 'unknown'}`,
    where,
    [p.type, p.reg && p.reg !== fn ? p.reg : ''].filter(Boolean).join(' · '),
  ];
  return lines.filter(Boolean).join('\n');
}

// ---- Telegram ----------------------------------------------------------------------------------------------
async function telegram(cfg, method, params) {
  const r = await fetch(`https://api.telegram.org/bot${cfg.botToken}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params || {}) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error('telegram: ' + (j.description || 'HTTP ' + r.status));
  return j.result;
}
async function sendAlert(cfg, body) {
  const m = await telegram(cfg, 'sendMessage', { chat_id: cfg.chatId, text: body, disable_web_page_preview: true });
  return { via: 'telegram', id: m.message_id };
}
// Setup helper: after messaging the bot once, this lists the chats that wrote to it, so the chat ID can be copied.
async function findChats(env) {
  const cfg = settings(env);
  if (!cfg.botToken) throw new Error('Set TELEGRAM_BOT_TOKEN first');
  const me = await telegram(cfg, 'getMe'); // which bot the token belongs to, so the right one gets the message
  const hook = await telegram(cfg, 'getWebhookInfo').catch(() => ({})); // a webhook would hide messages from getUpdates
  if (hook.url) return { bot: '@' + me.username, chats: [], note: 'This bot sends its messages to another address (a webhook), so they never reach this page. Open this link again with &setup=clearhook added to stop that, then send the bot a new message.' };
  const ups = await telegram(cfg, 'getUpdates', { limit: 100, timeout: 0 });
  const chats = new Map();
  for (const u of ups) { const c = (u.message || u.edited_message || u.channel_post || {}).chat; if (c) chats.set(c.id, { chatId: String(c.id), name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.title || c.username || '' }); }
  const bot = '@' + me.username;
  return { bot, chats: [...chats.values()], note: chats.size ? 'Put the chatId in TELEGRAM_CHAT_ID.' : `No messages yet: in Telegram, search for ${bot} (the bot this token belongs to), send it any message, then load this again. The bot doesn't reply.` };
}
async function clearHook(env) {
  const cfg = settings(env);
  if (!cfg.botToken) throw new Error('Set TELEGRAM_BOT_TOKEN first');
  await telegram(cfg, 'deleteWebhook', { drop_pending_updates: false });
  return { note: 'Done. Send the bot a new message, then open the &setup=chats link again.' };
}
async function sendTest(env) {
  const cfg = settings(env);
  if (!cfg.botToken || !cfg.chatId) throw new Error('Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID first');
  return sendAlert(cfg, 'Flight alerts are connected. You will get a message here when a plane comes within ' + cfg.radiusMi + ' mi.');
}

// ---- one check ---------------------------------------------------------------------------------------------
// opts.authorized: the caller gave the secret. opts.dry: report only. Returns a JSON-able summary.
async function check(env, opts = {}) {
  const cfg = settings(env);
  const canSend = !!(cfg.botToken && cfg.chatId);
  const live = opts.authorized && !opts.dry && canSend;
  const h = await home(cfg);
  const radiusNm = cfg.radiusMi * NM_PER_MI;
  const feed = await relay({ lat: h.lat, lon: h.lon, r: Math.ceil(radiusNm + 6) });
  if (feed.status !== 200) throw new Error('feeds: ' + feed.body.error);

  const hits = feed.body.ac.map(norm)
    .filter((p) => p.hex && !p.ground && hasXY(p) && p.age <= 30)
    .map((p) => ({ p, now: distNm(h.lat, h.lon, p.lat, p.lon), ahead: closestAhead(p, h) }))
    .filter((x) => Math.min(x.now, x.ahead) <= radiusNm)
    .sort((a, b) => Math.min(a.now, a.ahead) - Math.min(b.now, b.ahead));

  const out = { address: h.label, radiusMi: cfg.radiusMi, feed: feed.body.src, mode: live ? 'live' : 'dry run', inRange: hits.length, sent: [], skipped: [] };
  if (!opts.authorized) out.note = 'Dry run: add ?key=<CRON_SECRET> to send alerts.';
  else if (!canSend) out.note = 'Dry run: set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to send alerts.';
  if (live && !cfg.redisUrl) out.warning = 'No Upstash Redis set up, so the same plane may be sent more than once.';

  const hour = 'notify:hour:' + new Date().toISOString().slice(0, 13);
  for (const { p } of hits) {
    let route = null;
    if (p.cs) { const r = await relay({ kind: 'route', callsign: p.cs }).catch(() => null); route = r && r.status === 200 && r.body.legs ? r.body : null; }
    const text = message(p, h, currentLeg(p, route), route && route.airline, cfg.radiusMi);
    if (!live) { out.sent.push({ hex: p.hex, text, sent: false }); continue; }
    // once per plane per NOTIFY_REPEAT_MIN minutes: SET .. NX only succeeds the first time
    const first = cfg.redisUrl ? await redis(cfg, 'SET', 'notify:seen:' + p.hex, '1', 'NX', 'EX', cfg.repeatMin * 60) : seenInMemory(p.hex, cfg.repeatMin);
    if (!first) { out.skipped.push({ hex: p.hex, why: 'already sent' }); continue; }
    const n = cfg.redisUrl ? await redis(cfg, 'INCR', hour) : 0;
    if (cfg.redisUrl && n === 1) await redis(cfg, 'EXPIRE', hour, 3700);
    if (n > cfg.maxPerHour) { out.skipped.push({ hex: p.hex, why: `hourly limit of ${cfg.maxPerHour} reached` }); continue; }
    try { out.sent.push({ hex: p.hex, text, sent: true, ...(await sendAlert(cfg, text)) }); }
    catch (e) {
      out.skipped.push({ hex: p.hex, why: e.message });
      if (cfg.redisUrl) await redis(cfg, 'DEL', 'notify:seen:' + p.hex).catch(() => {}); // try again next minute
    }
  }
  return out;
}
const memSeen = new Map();
function seenInMemory(hex, repeatMin) {
  const t = memSeen.get(hex), now = Date.now();
  if (t && now - t < repeatMin * 60e3) return false;
  memSeen.set(hex, now); return true;
}

module.exports = { check, findChats, clearHook, sendTest, settings, closestAhead, message, currentLeg };
