import crypto from 'crypto';
import { verifyWebhookSignature, SquareApiError } from '../services/square/squareClient';

describe('Square webhook signature', () => {
  const KEY = 'test-signature-key';
  const URL = 'https://example.vercel.app/api/square/webhook';
  const body = Buffer.from(JSON.stringify({ event_id: 'evt_1', type: 'payment.updated' }));
  const sign = (b: Buffer, key = KEY, url = URL) => crypto.createHmac('sha256', key).update(url + b.toString('utf8')).digest('base64');

  beforeEach(() => {
    process.env.SQUARE_WEBHOOK_SIGNATURE_KEY = KEY;
    process.env.SQUARE_WEBHOOK_URL = URL;
  });

  it('accepts a signature over notification URL + raw body', () => {
    expect(verifyWebhookSignature(body, sign(body))).toBe(true);
  });

  it('rejects a tampered body', () => {
    const tampered = Buffer.from(body.toString().replace('evt_1', 'evt_2'));
    expect(verifyWebhookSignature(tampered, sign(body))).toBe(false);
  });

  it('rejects a signature made with another key or URL', () => {
    expect(verifyWebhookSignature(body, sign(body, 'other-key'))).toBe(false);
    expect(verifyWebhookSignature(body, sign(body, KEY, 'https://evil.example/hook'))).toBe(false);
  });

  it('fails closed when signature, body or config is missing', () => {
    expect(verifyWebhookSignature(body, undefined)).toBe(false);
    expect(verifyWebhookSignature(undefined, sign(body))).toBe(false);
    delete process.env.SQUARE_WEBHOOK_SIGNATURE_KEY;
    expect(verifyWebhookSignature(body, sign(body))).toBe(false);
  });
});

describe('SquareApiError', () => {
  it('classifies card declines as card errors', () => {
    const err = new SquareApiError(400, [{ category: 'PAYMENT_METHOD_ERROR', code: 'CARD_DECLINED', detail: 'Card declined.' }], {});
    expect(err.isCardError).toBe(true);
    expect(err.code).toBe('CARD_DECLINED');
    expect(err.message).toBe('Card declined.');
  });

  it('does not treat auth or server failures as card errors', () => {
    expect(new SquareApiError(401, [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED' }], {}).isCardError).toBe(false);
  });
});
