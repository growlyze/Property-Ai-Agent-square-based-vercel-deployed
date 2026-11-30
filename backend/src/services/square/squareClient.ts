import crypto from 'crypto';

/**
 * Minimal Square REST client.
 *
 * We call the Square HTTP API directly instead of the `square` SDK: the handful
 * of endpoints we use are stable, it keeps the serverless bundle small, and it
 * avoids the SDK's breaking renames between major versions.
 *
 * Environment:
 *   SQUARE_ENVIRONMENT      sandbox | production            (default sandbox)
 *   SQUARE_ACCESS_TOKEN     server-side access token          (required)
 *   SQUARE_APPLICATION_ID   Web Payments SDK app id           (public)
 *   SQUARE_LOCATION_ID      default location for payments     (public)
 *   SQUARE_WEBHOOK_SIGNATURE_KEY  webhook subscription signature key
 *   SQUARE_WEBHOOK_URL      exact notification URL registered with Square
 *   SQUARE_VERSION          optional Square-Version header; omitted = app default
 */

export type SquareEnvironment = 'sandbox' | 'production';

export interface Money {
  amount: number; // smallest currency unit (cents)
  currency: string;
}

export interface SquareErrorDetail {
  category?: string;
  code?: string;
  detail?: string;
  field?: string;
}

export class SquareApiError extends Error {
  status: number;
  errors: SquareErrorDetail[];
  body: any;

  constructor(status: number, errors: SquareErrorDetail[], body: any) {
    const first = errors[0];
    super(first?.detail || first?.code || `Square API error (HTTP ${status})`);
    this.name = 'SquareApiError';
    this.status = status;
    this.errors = errors;
    this.body = body;
  }

  /** Card-side failures (declines, CVV, expired...) as opposed to our bugs or outages. */
  get isCardError(): boolean {
    return this.errors.some((e) => e.category === 'PAYMENT_METHOD_ERROR');
  }

  get code(): string | undefined {
    return this.errors[0]?.code;
  }
}

export const squareConfig = {
  get environment(): SquareEnvironment {
    return process.env.SQUARE_ENVIRONMENT === 'production' ? 'production' : 'sandbox';
  },
  get accessToken(): string | undefined {
    return process.env.SQUARE_ACCESS_TOKEN || undefined;
  },
  get applicationId(): string | undefined {
    return process.env.SQUARE_APPLICATION_ID || undefined;
  },
  get defaultLocationId(): string | undefined {
    return process.env.SQUARE_LOCATION_ID || undefined;
  },
  get webhookSignatureKey(): string | undefined {
    return process.env.SQUARE_WEBHOOK_SIGNATURE_KEY || undefined;
  },
  get webhookUrl(): string | undefined {
    return process.env.SQUARE_WEBHOOK_URL || undefined;
  },
  get baseUrl(): string {
    return this.environment === 'production'
      ? 'https://connect.squareup.com'
      : 'https://connect.squareupsandbox.com';
  },
  /** Server can talk to Square at all. */
  get isConfigured(): boolean {
    return Boolean(this.accessToken && this.defaultLocationId);
  },
  /** Browser can render the card form. */
  get isWebPaymentsReady(): boolean {
    return Boolean(this.isConfigured && this.applicationId);
  },
};

export const newIdempotencyKey = (): string => crypto.randomUUID();

async function request<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const token = squareConfig.accessToken;
  if (!token) {
    throw new SquareApiError(503, [{ category: 'CONFIG', code: 'NOT_CONFIGURED', detail: 'Square is not configured (SQUARE_ACCESS_TOKEN missing).' }], null);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (process.env.SQUARE_VERSION) headers['Square-Version'] = process.env.SQUARE_VERSION;

  const res = await fetch(`${squareConfig.baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }

  if (!res.ok || (Array.isArray(json.errors) && json.errors.length > 0 && !json.payment)) {
    throw new SquareApiError(res.status, Array.isArray(json.errors) ? json.errors : [], json);
  }
  return json as T;
}

// ---- Locations --------------------------------------------------------------

export const listLocations = async () =>
  (await request<{ locations?: any[] }>('GET', '/v2/locations')).locations ?? [];

const currencyCache = new Map<string, string>();

/**
 * The currency a Square location settles in (USD, AUD, CAD, GBP...). Square
 * rejects payments whose currency differs from the location's, so every amount
 * is sent in this currency. Cached per process; SQUARE_CURRENCY overrides.
 */
export async function locationCurrency(locationId: string): Promise<string> {
  if (process.env.SQUARE_CURRENCY) return process.env.SQUARE_CURRENCY.toUpperCase();
  const cached = currencyCache.get(locationId);
  if (cached) return cached;
  const loc = (await request<{ location?: any }>('GET', `/v2/locations/${encodeURIComponent(locationId)}`)).location;
  const currency = String(loc?.currency || 'USD').toUpperCase();
  currencyCache.set(locationId, currency);
  return currency;
}

// ---- Customers & cards ------------------------------------------------------

export const createCustomer = async (input: {
  givenName?: string;
  familyName?: string;
  email?: string;
  phone?: string;
  referenceId?: string;
}) =>
  (
    await request<{ customer: any }>('POST', '/v2/customers', {
      idempotency_key: newIdempotencyKey(),
      given_name: input.givenName,
      family_name: input.familyName,
      email_address: input.email,
      phone_number: input.phone || undefined,
      reference_id: input.referenceId,
    })
  ).customer;

export const createCard = async (input: {
  sourceId: string;
  customerId: string;
  referenceId?: string;
  verificationToken?: string;
  cardholderName?: string;
}) =>
  (
    await request<{ card: any }>('POST', '/v2/cards', {
      idempotency_key: newIdempotencyKey(),
      source_id: input.sourceId,
      verification_token: input.verificationToken,
      card: {
        customer_id: input.customerId,
        reference_id: input.referenceId,
        cardholder_name: input.cardholderName,
      },
    })
  ).card;

export const disableCard = async (cardId: string) =>
  (await request<{ card: any }>('POST', `/v2/cards/${encodeURIComponent(cardId)}/disable`)).card;

// ---- Payments & refunds -----------------------------------------------------

export const createPayment = async (input: {
  idempotencyKey: string;
  sourceId: string; // card id on file
  customerId: string;
  amount: Money;
  locationId: string;
  referenceId?: string;
  note?: string;
}) =>
  (
    await request<{ payment: any }>('POST', '/v2/payments', {
      idempotency_key: input.idempotencyKey,
      source_id: input.sourceId,
      customer_id: input.customerId,
      amount_money: input.amount,
      location_id: input.locationId,
      reference_id: input.referenceId,
      note: input.note,
      autocomplete: true,
    })
  ).payment;

export const getPayment = async (paymentId: string) =>
  (await request<{ payment: any }>('GET', `/v2/payments/${encodeURIComponent(paymentId)}`)).payment;

export const refundPayment = async (input: { idempotencyKey: string; paymentId: string; amount: Money; reason?: string }) =>
  (
    await request<{ refund: any }>('POST', '/v2/refunds', {
      idempotency_key: input.idempotencyKey,
      payment_id: input.paymentId,
      amount_money: input.amount,
      reason: input.reason,
    })
  ).refund;

// ---- Orders & invoices ------------------------------------------------------

export const createOrder = async (input: {
  idempotencyKey: string;
  locationId: string;
  customerId: string;
  referenceId?: string;
  lineItem: { name: string; amount: Money; note?: string };
}) =>
  (
    await request<{ order: any }>('POST', '/v2/orders', {
      idempotency_key: input.idempotencyKey,
      order: {
        location_id: input.locationId,
        customer_id: input.customerId,
        reference_id: input.referenceId,
        line_items: [
          {
            name: input.lineItem.name,
            quantity: '1',
            note: input.lineItem.note,
            base_price_money: input.lineItem.amount,
          },
        ],
      },
    })
  ).order;

/**
 * Create and publish an invoice for an existing order. With a card on file
 * (`cardId`) the invoice is set to autopay that card on the due date; without
 * one Square emails the customer a link to pay.
 */
export const createAndPublishInvoice = async (input: {
  idempotencyKey: string;
  locationId: string;
  orderId: string;
  customerId: string;
  dueDate: string; // YYYY-MM-DD
  title: string;
  description?: string;
  cardId?: string;
  currency?: string;
}) => {
  const created = (
    await request<{ invoice: any }>('POST', '/v2/invoices', {
      idempotency_key: `${input.idempotencyKey}-create`,
      invoice: {
        location_id: input.locationId,
        order_id: input.orderId,
        primary_recipient: { customer_id: input.customerId },
        payment_requests: [
          input.cardId
            ? {
                request_type: 'BALANCE',
                due_date: input.dueDate,
                automatic_payment_source: 'CARD_ON_FILE',
                card_id: input.cardId,
              }
            : {
                request_type: 'BALANCE',
                due_date: input.dueDate,
                automatic_payment_source: 'NONE',
              },
        ],
        delivery_method: 'EMAIL',
        // ACH bank transfer is US-only; other countries accept cards.
        accepted_payment_methods: { card: true, square_gift_card: false, bank_account: (input.currency ?? 'USD') === 'USD' },
        title: input.title,
        description: input.description,
      },
    })
  ).invoice;

  const published = (
    await request<{ invoice: any }>('POST', `/v2/invoices/${encodeURIComponent(created.id)}/publish`, {
      version: created.version,
      idempotency_key: `${input.idempotencyKey}-publish`,
    })
  ).invoice;

  return published;
};

export const cancelInvoice = async (invoiceId: string, version: number) =>
  (
    await request<{ invoice: any }>('POST', `/v2/invoices/${encodeURIComponent(invoiceId)}/cancel`, { version })
  ).invoice;

export const getInvoice = async (invoiceId: string) =>
  (await request<{ invoice: any }>('GET', `/v2/invoices/${encodeURIComponent(invoiceId)}`)).invoice;

// ---- Webhooks ---------------------------------------------------------------

/**
 * Verify `x-square-hmacsha256-signature`: base64(HMAC-SHA256(signatureKey,
 * notificationUrl + rawBody)). Constant-time compare; returns false (never
 * throws) on any missing input so callers can fail closed with a 400/401.
 */
export function verifyWebhookSignature(rawBody: Buffer | undefined, signature: string | undefined): boolean {
  const key = squareConfig.webhookSignatureKey;
  const url = squareConfig.webhookUrl;
  if (!rawBody || !signature || !key || !url) return false;

  const expected = crypto
    .createHmac('sha256', key)
    .update(url + rawBody.toString('utf8'))
    .digest('base64');

  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
