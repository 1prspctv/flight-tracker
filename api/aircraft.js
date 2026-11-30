// Vercel serverless function: /api/aircraft?lat=..&lon=..&r=..  and  /api/aircraft?kind=route&callsign=..&lat=..&lon=..
const relay = require('./_relay');
module.exports = async (req, res) => {
  const { status, body } = await relay(req.query || {});
  res.setHeader('Cache-Control', status === 200 ? 'public, s-maxage=5' : 'no-store');
  res.status(status).json(body);
};
