import api from './api';

/** Square is the platform's payment provider. Client for /api/square. */

export interface SquareConfig {
  provider: 'square';
  environment: 'sandbox' | 'production';
  enabled: boolean;
  applicationId: string | null;
  locationId: string | null;
  sdkUrl: string;
}

export interface SquareCard {
  id: string;
  brand: string | null;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  isDefault: boolean;
  createdAt: string;
}

export type SquarePaymentStatus = 'PENDING' | 'COMPLETED' | 'FAILED' | 'INVOICED' | 'REFUNDED' | 'CANCELED';

export interface SquarePayment {
  id: string;
  kind: 'REPAIR' | 'RENT';
  status: SquarePaymentStatus;
  amount: number;
  refunded: number;
  currency: string;
  description: string | null;
  period: string | null;
  workOrderId: string | null;
  leaseId: string | null;
  rentalId: string;
  payer: { name: string; email: string } | null;
  rental: string | null;
  workOrder: string | null;
  squarePaymentId: string | null;
  squareInvoiceId: string | null;
  squareLocationId: string | null;
  invoiceUrl: string | null;
  receiptUrl: string | null;
  autopay: boolean;
  attempts: number;
  failureReason: string | null;
  needsAttention: boolean;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SquareOverview {
  provider: {
    name: 'Square';
    currency: string | null;
    environment: 'sandbox' | 'production';
    configured: boolean;
    cardFormReady: boolean;
    webhooksConfigured: boolean;
    defaultLocationId: string | null;
  };
  collectedThisMonth: number;
  collectedCount: number;
  outstandingInvoices: { count: number; amount: number };
  needsAttention: number;
  failed: number;
  refundedTotal: number;
  readyToCharge: number;
  recent: SquarePayment[];
}

export interface ReadyToCharge {
  workOrderId: string;
  title: string;
  rental: string | null;
  completedAt: string | null;
  suggestedAmount: number | null;
  tenant: { name: string; email: string } | null;
  cardOnFile: { brand: string | null; last4: string | null } | null;
  previousAttempt: { status: string; failureReason: string | null; attempts: number } | null;
}

export interface SquareLocationsInfo {
  defaultLocationId: string | null;
  locations: { id: string; name: string; status: string; currency: string }[];
  rentals: { id: string; title: string; squareLocationId: string | null }[];
}

const data = <T,>(p: Promise<{ data: { data: T } }>) => p.then((r) => r.data.data);

const squareService = {
  config: () => data<SquareConfig>(api.get('/square/config')),

  // the signed-in user's own
  myCards: () => data<SquareCard[]>(api.get('/square/me/cards')),
  saveCard: (sourceId: string, verificationToken?: string) =>
    data<SquareCard>(api.post('/square/me/cards', { sourceId, verificationToken })),
  removeCard: (id: string) => api.delete(`/square/me/cards/${id}`),
  myPayments: () => data<SquarePayment[]>(api.get('/square/me/payments')),

  // staff
  overview: () => data<SquareOverview>(api.get('/square/overview')),
  payments: async (params: { page?: number; limit?: number; status?: string; kind?: string; needsAttention?: boolean }) =>
    (await api.get<{ data: SquarePayment[]; total: number; page: number; limit: number }>('/square/payments', { params })).data,
  readyToCharge: () => data<ReadyToCharge[]>(api.get('/square/ready-to-charge')),
  chargeWorkOrder: (workOrderId: string, amount?: number) =>
    data<SquarePayment>(api.post(`/square/work-orders/${workOrderId}/charge`, amount ? { amount } : {})),
  rentInvoice: (leaseId: string, period?: string) =>
    data<SquarePayment>(api.post(`/square/leases/${leaseId}/rent-invoice`, period ? { period } : {})),
  refund: (id: string, amount?: number, reason?: string) =>
    data<SquarePayment>(api.post(`/square/payments/${id}/refund`, { amount, reason })),
  resolve: (id: string) => data<SquarePayment>(api.post(`/square/payments/${id}/resolve`)),

  // admin
  locations: () => data<SquareLocationsInfo>(api.get('/square/locations')),
  setRentalLocation: (rentalId: string, squareLocationId: string | null) =>
    data<{ id: string; squareLocationId: string | null }>(api.put(`/square/rentals/${rentalId}/location`, { squareLocationId })),
};

export default squareService;
