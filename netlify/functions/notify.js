// Netlify version of /api/notify (see api/notify.js).
const crypto = require('crypto');
const { check, findChats, clearHook, sendTest } = require('../../api/_notify');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const reply = (statusCode, body) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
exports.handler = async (event) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return reply(503, { error: 'Flight alerts are not set up yet (CRON_SECRET is missing).' });
  const q = event.queryStringParameters || {};
  const given = q.key || String((event.headers || {}).authorization || '').replace(/^Bearer\s+/i, '');
  if (!given || !same(given, secret)) return reply(401, { error: 'Add ?key=<CRON_SECRET>.' });
  try { return reply(200, q.setup === 'chats' ? await findChats(process.env) : q.setup === 'clearhook' ? await clearHook(process.env) : q.setup === 'test' ? await sendTest(process.env) : await check(process.env, { authorized: true, dry: q.dry === '1' })); }
  catch (e) { return reply(502, { error: e.message }); }
};
