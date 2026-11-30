/**
 * Vercel serverless function: the whole Express API.
 *
 * vercel.json rewrites /api/* and /uploads/* here; Express still sees the
 * original URL. The compiled backend comes from `node backend/scripts/build-vercel.js`
 * (run by the Vercel build command), see backend/src/vercel.ts.
 */
module.exports = require('../backend/dist-vercel/vercel.js');
