// Vercel serverless function: /api/aircraft?lat=..&lon=..&r=..  and  /api/aircraft?kind=route&callsign=..&lat=..&lon=..
const relay = require('./_relay');
module.exports = async (req, res) => {
  const q = req.query || {};
  const { status, body } = await relay(q);
  res.setHeader('Cache-Control', status !== 200 ? 'no-store' : (q.kind === 'route' ? 'public, s-maxage=21600' : 'public, s-maxage=5'));
  res.status(status).json(body);
};
