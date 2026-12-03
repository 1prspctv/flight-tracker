// Vercel serverless function: /api/notify?key=<CRON_SECRET>[&dry=1]
// Called about once a minute by an outside scheduler; sends a Telegram alert when a plane comes near the address. See api/_notify.js.
// Setup helpers: &setup=chats lists the chat IDs that have messaged the bot; &setup=test sends one test message.
const crypto = require('crypto');
const { check, findChats, clearHook, sendTest } = require('./_notify');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(503).json({ error: 'Flight alerts are not set up yet (CRON_SECRET is missing).' });
  const q = req.query || {};
  const given = q.key || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!given || !same(given, secret)) return res.status(401).json({ error: 'Add ?key=<CRON_SECRET>.' });
  try {
    const out = q.setup === 'chats' ? await findChats(process.env) : q.setup === 'clearhook' ? await clearHook(process.env) : q.setup === 'test' ? await sendTest(process.env) : await check(process.env, { authorized: true, dry: q.dry === '1' });
    res.status(200).json(out);
  }
  catch (e) { res.status(502).json({ error: e.message }); }
};
