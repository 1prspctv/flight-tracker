// Netlify function, served at /api/aircraft through netlify.toml. Same behaviour as the Vercel one.
const relay = require('../../api/_relay');
exports.handler = async (event) => {
  const { status, body } = await relay(event.queryStringParameters || {});
  return { statusCode: status, headers: { 'Content-Type': 'application/json', 'Cache-Control': status === 200 ? 'public, s-maxage=5' : 'no-store' }, body: JSON.stringify(body) };
};
