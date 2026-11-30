// Netlify function, served at /api/aircraft through netlify.toml. Same behaviour as the Vercel one.
const relay = require('../../api/_relay');
exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const { status, body } = await relay(q);
  return { statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': status !== 200 ? 'no-store' : (q.kind === 'route' ? 'public, s-maxage=21600' : 'public, s-maxage=1') }, body: JSON.stringify(body) };
};
