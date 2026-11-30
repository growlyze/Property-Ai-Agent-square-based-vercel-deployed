import { Prisma, SquarePayment } from '@prisma/client';
import { prisma } from '../../config/database';
import logger from '../../utils/logger';
import * as square from './squareClient';
import { SquareApiError, squareConfig, locationCurrency } from './squareClient';

/**
 * Square payments: the single payment provider for Property AI Agent.
 *
 *  Repairs  - the tenant saves a card when reporting an issue (card on file,
 *             no hold). When the work order is COMPLETED a manager approves the
 *             charge; a declined card automatically becomes a Square invoice
 *             with a pay link.
 *  Rent     - one Square invoice per lease per month. With a card on file the
 *             invoice autopays; otherwise Square emails a pay link.
 *  Safety   - a work order can only ever have one SquarePayment row (unique
 *             workOrderId) and a lease one per month (unique leaseId+period);
 *             every Square call carries an idempotency key; webhook events are
 *             deduplicated by event id.
 */

export class PaymentError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const INVOICE_DUE_DAYS = 7;

export const toCents = (dollars: number | null | undefined): number =>
  dollars == null || !Number.isFinite(dollars) ? 0 : Math.round(dollars * 100);

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, days: number) => new Date(d.getTime() + days * 86_400_000);
export const periodOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

function requireConfigured() {
  if (!squareConfig.isConfigured) {
    throw new PaymentError(503, 'Square is not configured. Set SQUARE_ACCESS_TOKEN and SQUARE_LOCATION_ID.');
  }
}

/** Square location for a property: its own, else the environment default. */
export function locationFor(rental: { squareLocationId?: string | null }): string {
  const id = rental.squareLocationId || squareConfig.defaultLocationId;
  if (!id) throw new PaymentError(503, 'No Square location configured for this property.');
  return id;
}

// ---------------------------------------------------------------------------
// Public config
// ---------------------------------------------------------------------------

export function publicConfig() {
  return {
    provider: 'square' as const,
    environment: squareConfig.environment,
    enabled: squareConfig.isWebPaymentsReady,
    applicationId: squareConfig.applicationId ?? null,
    locationId: squareConfig.defaultLocationId ?? null,
    currency: process.env.SQUARE_CURRENCY?.toUpperCase() ?? null,
    sdkUrl:
      squareConfig.environment === 'production'
        ? 'https://web.squarecdn.com/v1/square.js'
        : 'https://sandbox.web.squarecdn.com/v1/square.js',
  };
}

// ---------------------------------------------------------------------------
// Customers & cards on file
// ---------------------------------------------------------------------------

export async function ensureCustomer(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new PaymentError(404, 'User not found');
  if (user.squareCustomerId) return user.squareCustomerId;

  requireConfigured();
  const customer = await square.createCustomer({
    givenName: user.firstName,
    familyName: user.lastName,
    email: user.email,
    // Square validates phone numbers strictly; only send a full E.164 number.
    phone: user.phone && /^\+\d{8,15}$/.test(user.phone.replace(/[\s()-]/g, '')) ? user.phone.replace(/[\s()-]/g, '') : undefined,
    referenceId: user.id,
  });
  await prisma.user.update({ where: { id: user.id }, data: { squareCustomerId: customer.id } });
  return customer.id;
}

export const cardDto = (c: { id: string; brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null; isDefault: boolean; createdAt: Date }) => ({
  id: c.id,
  brand: c.brand,
  last4: c.last4,
  expMonth: c.expMonth,
  expYear: c.expYear,
  isDefault: c.isDefault,
  createdAt: c.createdAt.toISOString(),
});

export async function listCards(userId: string) {
  const cards = await prisma.squareCard.findMany({
    where: { userId },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
  });
  return cards.map(cardDto);
}

/** Store a tokenized card (from the Web Payments SDK) on the user's Square customer. */
export async function saveCard(userId: string, sourceId: string, verificationToken?: string) {
  requireConfigured();
  if (!sourceId || typeof sourceId !== 'string') throw new PaymentError(400, 'sourceId is required');

  const customerId = await ensureCustomer(userId);
  let card: any;
  try {
    card = await square.createCard({ sourceId, customerId, referenceId: userId, verificationToken });
  } catch (err) {
    if (err instanceof SquareApiError && (err.isCardError || err.status === 400)) {
      throw new PaymentError(400, `Card was not accepted: ${err.message}`);
    }
    throw err;
  }

  const saved = await prisma.$transaction(async (tx) => {
    await tx.squareCard.updateMany({ where: { userId }, data: { isDefault: false } });
    return tx.squareCard.create({
      data: {
        userId,
        squareCardId: card.id,
        brand: card.card_brand ?? null,
        last4: card.last_4 ?? null,
        expMonth: card.exp_month ?? null,
        expYear: card.exp_year ?? null,
        isDefault: true,
      },
    });
  });
  return cardDto(saved);
}

export async function removeCard(userId: string, cardId: string) {
  const card = await prisma.squareCard.findFirst({ where: { id: cardId, userId } });
  if (!card) throw new PaymentError(404, 'Card not found');
  try {
    if (squareConfig.isConfigured) await square.disableCard(card.squareCardId);
  } catch (err) {
    logger.warn(`Square disableCard failed for ${card.squareCardId}: ${(err as Error).message}`);
  }
  await prisma.squareCard.delete({ where: { id: card.id } });
  if (card.isDefault) {
    const next = await prisma.squareCard.findFirst({ where: { userId }, orderBy: { createdAt: 'desc' } });
    if (next) await prisma.squareCard.update({ where: { id: next.id }, data: { isDefault: true } });
  }
}

const defaultCard = (userId: string) =>
  prisma.squareCard.findFirst({ where: { userId }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] });

// ---------------------------------------------------------------------------
// DTO
// ---------------------------------------------------------------------------

type PaymentWithRefs = SquarePayment & {
  Payer?: { firstName: string; lastName: string; email: string } | null;
  Rental?: { title: string } | null;
  WorkOrder?: { title: string } | null;
};

export const paymentDto = (p: PaymentWithRefs) => ({
  id: p.id,
  kind: p.kind,
  status: p.status,
  amount: p.amountCents / 100,
  refunded: p.refundedCents / 100,
  currency: p.currency,
  description: p.description,
  period: p.period,
  workOrderId: p.workOrderId,
  leaseId: p.leaseId,
  rentalId: p.rentalId,
  payer: p.Payer ? { name: `${p.Payer.firstName} ${p.Payer.lastName}`.trim(), email: p.Payer.email } : null,
  rental: p.Rental?.title ?? null,
  workOrder: p.WorkOrder?.title ?? null,
  squarePaymentId: p.squarePaymentId,
  squareInvoiceId: p.squareInvoiceId,
  squareLocationId: p.squareLocationId,
  invoiceUrl: p.invoiceUrl,
  receiptUrl: p.receiptUrl,
  autopay: Boolean(p.kind === 'RENT' && p.squareCardId),
  attempts: p.attempts,
  failureReason: p.failureReason,
  needsAttention: p.needsAttention,
  completedAt: p.completedAt?.toISOString() ?? null,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});

export const PAYMENT_INCLUDE = {
  Payer: { select: { firstName: true, lastName: true, email: true } },
  Rental: { select: { title: true } },
  WorkOrder: { select: { title: true } },
} as const;

// ---------------------------------------------------------------------------
// Invoices (shared by repair fallback and rent)
// ---------------------------------------------------------------------------

async function issueInvoice(row: SquarePayment, opts: { customerId: string; title: string; description?: string; dueDate: Date; cardId?: string; keyBase: string }) {
  const locationId = row.squareLocationId!;
  const order = await square.createOrder({
    idempotencyKey: `${opts.keyBase}-order`,
    locationId,
    customerId: opts.customerId,
    referenceId: row.id,
    lineItem: { name: opts.title, amount: { amount: row.amountCents, currency: row.currency } },
  });
  const invoice = await square.createAndPublishInvoice({
    idempotencyKey: opts.keyBase,
    locationId,
    orderId: order.id,
    customerId: opts.customerId,
    dueDate: isoDate(opts.dueDate),
    title: opts.title,
    description: opts.description,
    cardId: opts.cardId,
    currency: row.currency,
  });
  return { order, invoice };
}

// ---------------------------------------------------------------------------
// Repairs: charge a completed work order
// ---------------------------------------------------------------------------

const IN_FLIGHT_OR_DONE = ['PENDING', 'COMPLETED', 'INVOICED', 'REFUNDED'] as const;

export async function chargeWorkOrder(workOrderId: string, amountOverride?: number) {
  requireConfigured();

  const wo = await prisma.workOrder.findUnique({
    where: { id: workOrderId },
    include: {
      MaintenanceRequest: { include: { Rental: true, User: true } },
      CostEstimation: true,
      SquarePayment: true,
    },
  });
  if (!wo || !wo.MaintenanceRequest) throw new PaymentError(404, 'Work order not found');
  if (wo.status !== 'COMPLETED') throw new PaymentError(409, 'Only completed work orders can be charged.');

  const mr = wo.MaintenanceRequest;
  const amountCents =
    amountOverride != null
      ? toCents(amountOverride)
      : toCents(mr.actualCost ?? mr.estimatedCost ?? wo.CostEstimation?.estimatedCost ?? null);
  if (!(amountCents > 0)) {
    throw new PaymentError(400, 'Set a charge amount (the work order has no actual or estimated cost).');
  }

  const existing = wo.SquarePayment;
  if (existing && (IN_FLIGHT_OR_DONE as readonly string[]).includes(existing.status)) {
    throw new PaymentError(409, `This work order already has a ${existing.status.toLowerCase()} Square payment.`);
  }

  const locationId = locationFor(mr.Rental);
  const currency = await locationCurrency(locationId);
  const description = `Repair: ${wo.title} (${mr.Rental.title})`;

  // Claim the row atomically. Create fails with P2002 if another request beat us;
  // the retry path only moves FAILED/CANCELED rows back to PENDING.
  let row: SquarePayment;
  if (!existing) {
    try {
      row = await prisma.squarePayment.create({
        data: {
          kind: 'REPAIR',
          status: 'PENDING',
          amountCents,
          currency,
          description,
          payerId: mr.requestedById,
          rentalId: mr.rentalId,
          workOrderId: wo.id,
          squareLocationId: locationId,
          attempts: 1,
        },
      });
    } catch (err) {
      if ((err as Prisma.PrismaClientKnownRequestError).code === 'P2002') {
        throw new PaymentError(409, 'A charge for this work order is already in progress.');
      }
      throw err;
    }
  } else {
    const claimed = await prisma.squarePayment.updateMany({
      where: { id: existing.id, status: { in: ['FAILED', 'CANCELED'] } },
      data: {
        status: 'PENDING',
        amountCents,
        currency,
        description,
        squareLocationId: locationId,
        attempts: { increment: 1 },
        failureReason: null,
      },
    });
    if (claimed.count === 0) throw new PaymentError(409, 'A charge for this work order is already in progress.');
    row = (await prisma.squarePayment.findUnique({ where: { id: existing.id } }))!;
  }

  const customerId = await ensureCustomer(mr.requestedById);
  const card = await defaultCard(mr.requestedById);
  // Keyed on the payment row's own cuid (unique across databases), never on
  // business ids that a reseed or a second environment could reuse against the
  // same Square account. Payments allow <= 45 chars: 'wo_' + 25 + '_' + n.
  const keyBase = `wo_${row.id}_${row.attempts}`;

  if (card) {
    try {
      const payment = await square.createPayment({
        idempotencyKey: keyBase,
        sourceId: card.squareCardId,
        customerId,
        amount: { amount: amountCents, currency },
        locationId,
        referenceId: row.id,
        note: description.slice(0, 500),
      });
      if (payment.status === 'COMPLETED' || payment.status === 'APPROVED') {
        const done = await prisma.squarePayment.update({
          where: { id: row.id },
          data: {
            status: 'COMPLETED',
            squarePaymentId: payment.id,
            squareCardId: card.squareCardId,
            receiptUrl: payment.receipt_url ?? null,
            completedAt: new Date(),
            needsAttention: false,
          },
          include: PAYMENT_INCLUDE,
        });
        await prisma.maintenanceRequest.update({ where: { id: mr.id }, data: { actualCost: amountCents / 100 } });
        return paymentDto(done);
      }
      return await fallbackToInvoice(row, customerId, description, `Card payment ${String(payment.status).toLowerCase()}`);
    } catch (err) {
      if (err instanceof SquareApiError && err.isCardError) {
        return await fallbackToInvoice(row, customerId, description, `Card declined (${err.code ?? 'declined'})`);
      }
      const failed = await prisma.squarePayment.update({
        where: { id: row.id },
        data: { status: 'FAILED', needsAttention: true, failureReason: (err as Error).message.slice(0, 500) },
        include: PAYMENT_INCLUDE,
      });
      logger.error(`Square charge failed for work order ${wo.id}: ${(err as Error).message}`);
      return paymentDto(failed);
    }
  }

  return await fallbackToInvoice(row, customerId, description, 'No card on file');
}

async function fallbackToInvoice(row: SquarePayment, customerId: string, description: string, reason: string) {
  try {
    const { order, invoice } = await issueInvoice(row, {
      customerId,
      title: description.slice(0, 255),
      description: `${reason}. Please pay this invoice online.`,
      dueDate: addDays(new Date(), INVOICE_DUE_DAYS),
      keyBase: `woinv_${row.id}_${row.attempts}`,
    });
    const updated = await prisma.squarePayment.update({
      where: { id: row.id },
      data: {
        status: 'INVOICED',
        squareOrderId: order.id,
        squareInvoiceId: invoice.id,
        invoiceUrl: invoice.public_url ?? null,
        failureReason: reason,
        needsAttention: true,
      },
      include: PAYMENT_INCLUDE,
    });
    return paymentDto(updated);
  } catch (err) {
    const failed = await prisma.squarePayment.update({
      where: { id: row.id },
      data: {
        status: 'FAILED',
        needsAttention: true,
        failureReason: `${reason}; invoice could not be created: ${(err as Error).message}`.slice(0, 500),
      },
      include: PAYMENT_INCLUDE,
    });
    return paymentDto(failed);
  }
}

// ---------------------------------------------------------------------------
// Rent: one Square invoice per lease per month
// ---------------------------------------------------------------------------

export async function createRentInvoice(leaseId: string, period: string = periodOf(new Date())) {
  requireConfigured();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new PaymentError(400, 'period must be YYYY-MM');

  const lease = await prisma.lease.findUnique({ where: { id: leaseId }, include: { Rental: true, User: true } });
  if (!lease) throw new PaymentError(404, 'Lease not found');
  const amountCents = toCents(lease.rentAmount);
  if (!(amountCents > 0)) throw new PaymentError(400, 'Lease has no rent amount.');

  const already = await prisma.squarePayment.findUnique({
    where: { leaseId_period: { leaseId, period } },
    include: PAYMENT_INCLUDE,
  });
  if (already && already.status !== 'FAILED') return { created: false, payment: paymentDto(already) };

  const locationId = locationFor(lease.Rental);
  const currency = await locationCurrency(locationId);
  const title = `Rent ${period} - ${lease.Rental.title}`;
  const row =
    already ??
    (await prisma.squarePayment.create({
      data: {
        kind: 'RENT',
        status: 'PENDING',
        amountCents,
        currency,
        description: title,
        payerId: lease.tenantId,
        rentalId: lease.rentalId,
        leaseId,
        period,
        squareLocationId: locationId,
        attempts: 1,
      },
    }));
  if (already) {
    await prisma.squarePayment.update({ where: { id: row.id }, data: { status: 'PENDING', attempts: { increment: 1 }, failureReason: null } });
    row.attempts += 1;
  }

  try {
    const customerId = await ensureCustomer(lease.tenantId);
    const card = await defaultCard(lease.tenantId);
    const firstOfMonth = new Date(`${period}-01T00:00:00Z`);
    const today = new Date();
    const dueDate = firstOfMonth > today ? firstOfMonth : today;

    const { order, invoice } = await issueInvoice(row, {
      customerId,
      title,
      description: card ? `Autopay with ${card.brand ?? 'card'} ending ${card.last4 ?? ''}` : 'Pay online with card or bank transfer.',
      dueDate,
      cardId: card?.squareCardId,
      keyBase: `rent_${row.id}_${row.attempts}`,
    });
    const updated = await prisma.squarePayment.update({
      where: { id: row.id },
      data: {
        status: 'INVOICED',
        squareOrderId: order.id,
        squareInvoiceId: invoice.id,
        squareCardId: card?.squareCardId ?? null,
        invoiceUrl: invoice.public_url ?? null,
        needsAttention: false,
      },
      include: PAYMENT_INCLUDE,
    });
    return { created: true, payment: paymentDto(updated) };
  } catch (err) {
    const failed = await prisma.squarePayment.update({
      where: { id: row.id },
      data: { status: 'FAILED', needsAttention: true, failureReason: (err as Error).message.slice(0, 500) },
      include: PAYMENT_INCLUDE,
    });
    logger.error(`Square rent invoice failed for lease ${leaseId} ${period}: ${(err as Error).message}`);
    return { created: false, payment: paymentDto(failed) };
  }
}

/** Cron: invoice every active lease for the current month (idempotent). */
export async function runMonthlyRentInvoices(now = new Date()) {
  if (!squareConfig.isConfigured) return { skipped: 'square-not-configured', created: 0, failed: 0 };
  const period = periodOf(now);
  const leases = await prisma.lease.findMany({
    where: {
      status: 'ACTIVE',
      startDate: { lte: now },
      endDate: { gte: now },
      SquarePayments: { none: { period } },
    },
    select: { id: true },
    take: 200,
  });

  let created = 0;
  let failed = 0;
  for (const l of leases) {
    try {
      const r = await createRentInvoice(l.id, period);
      if (r.payment.status === 'FAILED') failed++;
      else if (r.created) created++;
    } catch (err) {
      failed++;
      logger.error(`Rent invoice cron failed for lease ${l.id}: ${(err as Error).message}`);
    }
  }
  return { period, candidates: leases.length, created, failed };
}

// ---------------------------------------------------------------------------
// Refunds, resolution
// ---------------------------------------------------------------------------

export async function refund(paymentRowId: string, amount?: number, reason?: string) {
  requireConfigured();
  const row = await prisma.squarePayment.findUnique({ where: { id: paymentRowId } });
  if (!row) throw new PaymentError(404, 'Payment not found');
  if (row.status !== 'COMPLETED') throw new PaymentError(409, 'Only completed payments can be refunded.');

  let paymentId = row.squarePaymentId;
  if (!paymentId && row.squareInvoiceId) {
    // Paid invoice: the Square payment id arrives via webhook; look it up if missing.
    const invoice = await square.getInvoice(row.squareInvoiceId);
    paymentId = invoice?.payment_requests?.[0]?.payment_id ?? null;
  }
  if (!paymentId) throw new PaymentError(409, 'The Square payment id is not known yet; try again in a minute.');

  const remaining = row.amountCents - row.refundedCents;
  const cents = amount != null ? toCents(amount) : remaining;
  if (!(cents > 0) || cents > remaining) throw new PaymentError(400, `Refund must be between $0.01 and $${(remaining / 100).toFixed(2)}.`);

  const refundRes = await square.refundPayment({
    idempotencyKey: `rf_${row.id}_${row.refundedCents}`.slice(0, 45),
    paymentId,
    amount: { amount: cents, currency: row.currency },
    reason: reason?.slice(0, 192),
  });

  const refundedCents = row.refundedCents + cents;
  const updated = await prisma.squarePayment.update({
    where: { id: row.id },
    data: {
      refundedCents,
      squarePaymentId: paymentId,
      status: refundedCents >= row.amountCents ? 'REFUNDED' : 'COMPLETED',
    },
    include: PAYMENT_INCLUDE,
  });
  return { refundId: refundRes.id, payment: paymentDto(updated) };
}

export async function resolve(paymentRowId: string) {
  const updated = await prisma.squarePayment.update({
    where: { id: paymentRowId },
    data: { needsAttention: false },
    include: PAYMENT_INCLUDE,
  });
  return paymentDto(updated);
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

async function markCompleted(row: SquarePayment, data: { squarePaymentId?: string | null; receiptUrl?: string | null }) {
  if (row.status === 'COMPLETED' || row.status === 'REFUNDED') return;
  await prisma.squarePayment.update({
    where: { id: row.id },
    data: {
      status: 'COMPLETED',
      completedAt: new Date(),
      needsAttention: false,
      squarePaymentId: data.squarePaymentId ?? row.squarePaymentId,
      receiptUrl: data.receiptUrl ?? row.receiptUrl,
    },
  });
  // Rent paid through Square also lands in the ledger the rent pages read.
  if (row.kind === 'RENT' && row.leaseId) {
    await prisma.transaction.create({
      data: {
        amount: row.amountCents / 100,
        type: 'RENT_PAYMENT',
        status: 'COMPLETED',
        leaseId: row.leaseId,
        description: `[method:credit_card] Square ${row.period ?? ''} rent`.trim(),
      },
    });
  }
}

export async function handleWebhookEvent(event: any): Promise<'processed' | 'duplicate' | 'ignored'> {
  const eventId: string | undefined = event?.event_id;
  const type: string = event?.type ?? 'unknown';
  if (!eventId) return 'ignored';

  try {
    await prisma.squareWebhookEvent.create({ data: { eventId, type } });
  } catch (err) {
    if ((err as Prisma.PrismaClientKnownRequestError).code === 'P2002') return 'duplicate';
    throw err;
  }

  const obj = event?.data?.object ?? {};

  if (type.startsWith('payment.')) {
    const p = obj.payment;
    if (!p) return 'ignored';
    const row =
      (await prisma.squarePayment.findUnique({ where: { squarePaymentId: p.id } })) ??
      (p.order_id ? await prisma.squarePayment.findFirst({ where: { squareOrderId: p.order_id } }) : null);
    if (!row) return 'ignored';

    if (p.status === 'COMPLETED') {
      await markCompleted(row, { squarePaymentId: p.id, receiptUrl: p.receipt_url });
      const refunded = Number(p.refunded_money?.amount ?? 0);
      if (refunded > 0) {
        await prisma.squarePayment.update({
          where: { id: row.id },
          data: { refundedCents: refunded, status: refunded >= row.amountCents ? 'REFUNDED' : 'COMPLETED' },
        });
      }
    } else if (p.status === 'FAILED' || p.status === 'CANCELED') {
      if (row.status === 'PENDING') {
        await prisma.squarePayment.update({
          where: { id: row.id },
          data: { status: 'FAILED', needsAttention: true, failureReason: `Square payment ${p.status.toLowerCase()}` },
        });
      }
    }
    return 'processed';
  }

  if (type.startsWith('invoice.')) {
    const inv = obj.invoice;
    if (!inv) return 'ignored';
    const row = await prisma.squarePayment.findUnique({ where: { squareInvoiceId: inv.id } });
    if (!row) return 'ignored';

    if (type === 'invoice.payment_made' || inv.status === 'PAID') {
      await markCompleted(row, { squarePaymentId: inv.payment_requests?.[0]?.payment_id ?? null });
    } else if (type === 'invoice.scheduled_charge_failed') {
      await prisma.squarePayment.update({
        where: { id: row.id },
        data: { needsAttention: true, failureReason: 'Autopay card was declined; the invoice stays open with a pay link.' },
      });
    } else if (inv.status === 'CANCELED') {
      await prisma.squarePayment.update({ where: { id: row.id }, data: { status: 'CANCELED', needsAttention: false } });
    } else if (inv.public_url && !row.invoiceUrl) {
      await prisma.squarePayment.update({ where: { id: row.id }, data: { invoiceUrl: inv.public_url } });
    }
    return 'processed';
  }

  if (type.startsWith('refund.')) {
    const r = obj.refund;
    if (r?.status === 'FAILED' || r?.status === 'REJECTED') {
      const row = await prisma.squarePayment.findUnique({ where: { squarePaymentId: r.payment_id } });
      if (row) {
        await prisma.squarePayment.update({
          where: { id: row.id },
          data: { needsAttention: true, failureReason: `Refund ${String(r.status).toLowerCase()}` },
        });
      }
    }
    return 'processed';
  }

  return 'ignored';
}

// ---------------------------------------------------------------------------
// Admin overview
// ---------------------------------------------------------------------------

export async function overview(rentalScope: Record<string, unknown> | undefined) {
  const where: Prisma.SquarePaymentWhereInput = rentalScope ? { Rental: rentalScope as Prisma.RentalWhereInput } : {};
  const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));

  const woScope: Prisma.WorkOrderWhereInput = rentalScope
    ? { MaintenanceRequest: { Rental: rentalScope as Prisma.RentalWhereInput } }
    : {};

  const [collected, invoiced, attention, failed, refunded, readyToCharge, recent] = await Promise.all([
    prisma.squarePayment.aggregate({
      where: { ...where, status: { in: ['COMPLETED', 'REFUNDED'] }, completedAt: { gte: monthStart } },
      _sum: { amountCents: true, refundedCents: true },
      _count: true,
    }),
    prisma.squarePayment.aggregate({ where: { ...where, status: 'INVOICED' }, _sum: { amountCents: true }, _count: true }),
    prisma.squarePayment.count({ where: { ...where, needsAttention: true } }),
    prisma.squarePayment.count({ where: { ...where, status: 'FAILED' } }),
    prisma.squarePayment.aggregate({ where: { ...where, refundedCents: { gt: 0 } }, _sum: { refundedCents: true } }),
    prisma.workOrder.count({
      where: {
        ...woScope,
        status: 'COMPLETED',
        OR: [{ SquarePayment: { is: null } }, { SquarePayment: { is: { status: { in: ['FAILED', 'CANCELED'] } } } }],
      },
    }),
    prisma.squarePayment.findMany({ where, include: PAYMENT_INCLUDE, orderBy: { updatedAt: 'desc' }, take: 6 }),
  ]);

  const currency =
    squareConfig.isConfigured && squareConfig.defaultLocationId
      ? await locationCurrency(squareConfig.defaultLocationId).catch(() => null)
      : null;

  return {
    provider: {
      name: 'Square',
      currency,
      environment: squareConfig.environment,
      configured: squareConfig.isConfigured,
      cardFormReady: squareConfig.isWebPaymentsReady,
      webhooksConfigured: Boolean(squareConfig.webhookSignatureKey && squareConfig.webhookUrl),
      defaultLocationId: squareConfig.defaultLocationId ?? null,
    },
    collectedThisMonth: ((collected._sum.amountCents ?? 0) - (collected._sum.refundedCents ?? 0)) / 100,
    collectedCount: collected._count,
    outstandingInvoices: { count: invoiced._count, amount: (invoiced._sum.amountCents ?? 0) / 100 },
    needsAttention: attention,
    failed,
    refundedTotal: (refunded._sum.refundedCents ?? 0) / 100,
    readyToCharge,
    recent: recent.map(paymentDto),
  };
}
