import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import logger from '../utils/logger';
import { rentCollectionService } from '../services/rentCollection.service';
import { documentExpirationService } from '../services/documentExpiration.service';
import { runMonthlyRentInvoices } from '../services/square/squarePayments.service';

/**
 * /api/cron — scheduled jobs.
 *
 * On Vercel there is no long-running process for `node-schedule`, so the daily
 * jobs that `src/index.ts` schedules in-process are exposed here and triggered
 * by Vercel Cron (see vercel.json). Vercel sends `Authorization: Bearer
 * <CRON_SECRET>`; anything else is rejected. The path is on requireAuth's
 * PUBLIC allowlist because the caller is Vercel, not a user.
 */
const router = Router();

const requireCronSecret = (req: Request, res: Response, next: NextFunction) => {
  const secret = process.env.CRON_SECRET;
  const header = req.headers.authorization ?? '';
  const expected = `Bearer ${secret}`;
  if (
    !secret ||
    header.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected))
  ) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
};

async function step<T>(name: string, fn: () => Promise<T>) {
  try {
    return { name, ok: true, result: await fn() };
  } catch (err) {
    logger.error(`Cron step ${name} failed: ${(err as Error).message}`);
    return { name, ok: false, error: (err as Error).message };
  }
}

/** Daily: Square rent invoices for the month, rent reminders, lease-expiry reminders. */
router.get('/daily', requireCronSecret, async (_req: Request, res: Response) => {
  const results = [
    await step('square-rent-invoices', () => runMonthlyRentInvoices()),
    await step('rent-reminders', () => rentCollectionService.collectDueRents()),
    await step('lease-expiry-reminders', () => documentExpirationService.sendExpirationReminders()),
  ];
  res.status(results.every((r) => r.ok) ? 200 : 207).json({ ranAt: new Date().toISOString(), results });
});

/** Square rent invoices only (also callable by hand for a re-run). */
router.get('/rent-invoices', requireCronSecret, async (_req: Request, res: Response) => {
  res.json(await step('square-rent-invoices', () => runMonthlyRentInvoices()));
});

export default router;
