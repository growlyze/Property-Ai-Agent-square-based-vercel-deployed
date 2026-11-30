/**
 * Vercel serverless entry for the API.
 *
 * `src/index.ts` is the long-running server (Docker / local dev): it listens on
 * a port, attaches Socket.io and starts in-process schedulers. None of that
 * exists on Vercel, so this module only prepares the Express app once per
 * function instance and hands it to the platform:
 *   - scheduled jobs run via Vercel Cron -> GET /api/cron/* (routes/cron.routes.ts)
 *   - realtime (Socket.io) is not available; the dashboard falls back to polling
 *   - MongoDB is optional: connected only when MONGODB_URI is set
 */
import type { Request, Response } from 'express';

if (!process.env.MONGODB_URI && !process.env.MONGODB_OPTIONAL) {
  process.env.MONGODB_OPTIONAL = 'true';
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const app = require('./app').default as (req: Request, res: Response) => void;

let mongoReady: Promise<void> | null = null;

function ensureMongo(): Promise<void> {
  if (process.env.MONGODB_OPTIONAL === 'true' || !process.env.MONGODB_URI) return Promise.resolve();
  if (!mongoReady) {
    mongoReady = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mongoose = require('mongoose');
      if (mongoose.connection.readyState === 0) {
        await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
      }
    })().catch((err) => {
      mongoReady = null;
      console.error('MongoDB connection failed (continuing without it):', err?.message);
    });
  }
  return mongoReady;
}

async function handler(req: Request, res: Response) {
  await ensureMongo();
  return app(req, res);
}

module.exports = handler;
module.exports.default = handler;
