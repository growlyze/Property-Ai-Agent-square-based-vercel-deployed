import { Router, Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import logger from '../utils/logger';
import { currentUserId, isAdmin, isOperator, rentalScopeFilter, workOrderScopeFilter, leaseScopeFilter } from '../utils/rentalAccess';
import * as svc from '../services/square/squarePayments.service';
import { PaymentError, PAYMENT_INCLUDE, paymentDto } from '../services/square/squarePayments.service';
import { listLocations, squareConfig, verifyWebhookSignature, SquareApiError } from '../services/square/squareClient';

/**
 * /api/square — Square is the platform's payment provider.
 *
 * Global `app.use('/api', requireAuth)` authenticates every route here except
 * `/square/webhook`, which is on the PUBLIC allowlist and is authenticated by
 * Square's HMAC signature over the raw body instead.
 */
const router = Router();

type Handler = (req: Request, res: Response) => Promise<unknown>;

const wrap = (fn: Handler) => async (req: Request, res: Response, _next: NextFunction) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof PaymentError) return res.status(err.status).json({ error: err.message });
    if (err instanceof SquareApiError) {
      logger.error(`Square API error: ${err.message} ${JSON.stringify(err.errors)}`);
      return res.status(err.status >= 500 || err.status === 401 ? 502 : 400).json({ error: `Square: ${err.message}` });
    }
    logger.error(`Square route error: ${(err as Error).stack || err}`);
    return res.status(500).json({ error: 'Payment request failed' });
  }
};

const operatorOnly = (req: Request, res: Response, next: NextFunction) => {
  if (!isOperator(req)) return res.status(403).json({ error: 'Only owners, managers and admins can manage payments.' });
  next();
};

const adminOnly = (req: Request, res: Response, next: NextFunction) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'Admin only.' });
  next();
};

const paymentScope = (req: Request): Prisma.SquarePaymentWhereInput => {
  const scope = rentalScopeFilter(req);
  return scope ? { Rental: scope as Prisma.RentalWhereInput } : {};
};

async function findScopedPayment(req: Request, id: string) {
  const row = await prisma.squarePayment.findFirst({ where: { id, ...paymentScope(req) } });
  if (!row) throw new PaymentError(404, 'Payment not found');
  return row;
}

const optionalAmount = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new PaymentError(400, 'amount must be a positive number of dollars');
  return n;
};

// ---------------------------------------------------------------------------
// Webhook (public, signature-verified)
// ---------------------------------------------------------------------------

router.post(
  '/webhook',
  wrap(async (req, res) => {
    const signature = req.headers['x-square-hmacsha256-signature'] as string | undefined;
    if (!verifyWebhookSignature(req.rawBody, signature)) {
      logger.warn('Rejected Square webhook: missing or invalid signature');
      return res.status(401).json({ error: 'Invalid Square signature' });
    }
    const outcome = await svc.handleWebhookEvent(req.body);
    return res.status(200).json({ received: true, outcome });
  })
);

// ---------------------------------------------------------------------------
// Config (any signed-in user; values are public by design)
// ---------------------------------------------------------------------------

router.get(
  '/config',
  wrap(async (_req, res) => res.json({ data: svc.publicConfig() }))
);

// ---------------------------------------------------------------------------
// The signed-in user's own cards and payments
// ---------------------------------------------------------------------------

router.get(
  '/me/cards',
  wrap(async (req, res) => res.json({ data: await svc.listCards(currentUserId(req)!) }))
);

router.post(
  '/me/cards',
  wrap(async (req, res) => {
    const { sourceId, verificationToken } = req.body ?? {};
    const card = await svc.saveCard(currentUserId(req)!, sourceId, verificationToken);
    res.status(201).json({ data: card });
  })
);

router.delete(
  '/me/cards/:id',
  wrap(async (req, res) => {
    await svc.removeCard(currentUserId(req)!, req.params.id);
    res.status(204).send();
  })
);

router.get(
  '/me/payments',
  wrap(async (req, res) => {
    const rows = await prisma.squarePayment.findMany({
      where: { payerId: currentUserId(req)! },
      include: PAYMENT_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    res.json({ data: rows.map(paymentDto) });
  })
);

// ---------------------------------------------------------------------------
// Staff: overview, list, actions
// ---------------------------------------------------------------------------

router.get(
  '/overview',
  operatorOnly,
  wrap(async (req, res) => res.json({ data: await svc.overview(rentalScopeFilter(req)) }))
);

router.get(
  '/payments',
  operatorOnly,
  wrap(async (req, res) => {
    const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? '25'), 10) || 25));
    const where: Prisma.SquarePaymentWhereInput = { ...paymentScope(req) };
    const status = String(req.query.status ?? '').toUpperCase();
    if (['PENDING', 'COMPLETED', 'FAILED', 'INVOICED', 'REFUNDED', 'CANCELED'].includes(status)) {
      where.status = status as Prisma.SquarePaymentWhereInput['status'];
    }
    const kind = String(req.query.kind ?? '').toUpperCase();
    if (kind === 'REPAIR' || kind === 'RENT') where.kind = kind;
    if (req.query.needsAttention === 'true') where.needsAttention = true;

    const [total, rows] = await Promise.all([
      prisma.squarePayment.count({ where }),
      prisma.squarePayment.findMany({
        where,
        include: PAYMENT_INCLUDE,
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    res.json({ data: rows.map(paymentDto), total, page, limit });
  })
);

/** Completed work orders that have not been charged yet (or whose charge failed). */
router.get(
  '/ready-to-charge',
  operatorOnly,
  wrap(async (req, res) => {
    const scope = workOrderScopeFilter(req);
    const rows = await prisma.workOrder.findMany({
      where: {
        AND: [
          ...(scope ? [scope as Prisma.WorkOrderWhereInput] : []),
          { status: 'COMPLETED' },
          { OR: [{ SquarePayment: { is: null } }, { SquarePayment: { is: { status: { in: ['FAILED', 'CANCELED'] } } } }] },
        ],
      },
      include: {
        CostEstimation: { select: { estimatedCost: true } },
        SquarePayment: { select: { status: true, failureReason: true, attempts: true } },
        MaintenanceRequest: {
          select: {
            title: true,
            actualCost: true,
            estimatedCost: true,
            Rental: { select: { title: true } },
            User: { select: { id: true, firstName: true, lastName: true, email: true, SquareCards: { select: { id: true, brand: true, last4: true }, take: 1, orderBy: { isDefault: 'desc' } } } },
          },
        },
      },
      orderBy: { completedAt: 'desc' },
      take: 100,
    });

    res.json({
      data: rows.map((wo) => {
        const mr = wo.MaintenanceRequest;
        const suggested = mr?.actualCost ?? mr?.estimatedCost ?? wo.CostEstimation?.estimatedCost ?? null;
        const card = mr?.User?.SquareCards?.[0];
        return {
          workOrderId: wo.id,
          title: wo.title,
          rental: mr?.Rental?.title ?? null,
          completedAt: wo.completedAt?.toISOString() ?? null,
          suggestedAmount: suggested,
          tenant: mr?.User ? { name: `${mr.User.firstName} ${mr.User.lastName}`.trim(), email: mr.User.email } : null,
          cardOnFile: card ? { brand: card.brand, last4: card.last4 } : null,
          previousAttempt: wo.SquarePayment ?? null,
        };
      }),
    });
  })
);

router.post(
  '/work-orders/:id/charge',
  operatorOnly,
  wrap(async (req, res) => {
    const scope = workOrderScopeFilter(req);
    const wo = await prisma.workOrder.findFirst({
      where: { AND: [{ id: req.params.id }, ...(scope ? [scope as Prisma.WorkOrderWhereInput] : [])] },
      select: { id: true },
    });
    if (!wo) throw new PaymentError(404, 'Work order not found');
    const payment = await svc.chargeWorkOrder(wo.id, optionalAmount(req.body?.amount));
    res.status(payment.status === 'COMPLETED' ? 201 : 202).json({ data: payment });
  })
);

router.post(
  '/leases/:id/rent-invoice',
  operatorOnly,
  wrap(async (req, res) => {
    const scope = leaseScopeFilter(req);
    const lease = await prisma.lease.findFirst({
      where: { AND: [{ id: req.params.id }, ...(scope ? [scope as Prisma.LeaseWhereInput] : [])] },
      select: { id: true },
    });
    if (!lease) throw new PaymentError(404, 'Lease not found');
    const result = await svc.createRentInvoice(lease.id, req.body?.period || undefined);
    res.status(result.created ? 201 : 200).json({ data: result.payment, created: result.created });
  })
);

router.post(
  '/payments/:id/refund',
  operatorOnly,
  wrap(async (req, res) => {
    const row = await findScopedPayment(req, req.params.id);
    const result = await svc.refund(row.id, optionalAmount(req.body?.amount), req.body?.reason);
    res.json({ data: result.payment, refundId: result.refundId });
  })
);

router.post(
  '/payments/:id/resolve',
  operatorOnly,
  wrap(async (req, res) => {
    const row = await findScopedPayment(req, req.params.id);
    res.json({ data: await svc.resolve(row.id) });
  })
);

// ---------------------------------------------------------------------------
// Admin: Square locations per property
// ---------------------------------------------------------------------------

router.get(
  '/locations',
  adminOnly,
  wrap(async (_req, res) => {
    const [locations, rentals] = await Promise.all([
      squareConfig.isConfigured ? listLocations() : Promise.resolve([]),
      prisma.rental.findMany({ select: { id: true, title: true, squareLocationId: true }, orderBy: { title: 'asc' }, take: 500 }),
    ]);
    res.json({
      data: {
        defaultLocationId: squareConfig.defaultLocationId ?? null,
        locations: locations.map((l: any) => ({ id: l.id, name: l.name, status: l.status, currency: l.currency })),
        rentals,
      },
    });
  })
);

router.put(
  '/rentals/:id/location',
  adminOnly,
  wrap(async (req, res) => {
    const value = req.body?.squareLocationId;
    if (value !== null && (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value))) {
      throw new PaymentError(400, 'squareLocationId must be a Square location id or null');
    }
    const rental = await prisma.rental.update({
      where: { id: req.params.id },
      data: { squareLocationId: value },
      select: { id: true, title: true, squareLocationId: true },
    });
    res.json({ data: rental });
  })
);

export default router;
