import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  InputAdornment,
  Link,
  MenuItem,
  Pagination,
  Snackbar,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import squareService, { ReadyToCharge, SquarePayment } from '../services/squareService';
import { apiErrorMessage } from '../services/workOrderService';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { EmptyState, ErrorNote, Loading, PageHeader, PageShell, fmtDate, money } from '../components/portal/PortalUI';
import SquarePaymentsPanel from '../components/square/SquarePaymentsPanel';

const STATUS_CHIP: Record<string, 'success' | 'warning' | 'error' | 'info' | 'default'> = {
  COMPLETED: 'success',
  INVOICED: 'warning',
  PENDING: 'info',
  FAILED: 'error',
  REFUNDED: 'default',
  CANCELED: 'default',
};

const StatusChip = ({ status }: { status: string }) => (
  <Chip size="small" label={status.charAt(0) + status.slice(1).toLowerCase()} color={STATUS_CHIP[status] ?? 'default'} />
);

const currentPeriod = () => new Date().toISOString().slice(0, 7);

// ---------------------------------------------------------------------------
// Ready to charge
// ---------------------------------------------------------------------------

function ChargeDialog({ item, onClose, onDone }: { item: ReadyToCharge | null; onClose: () => void; onDone: (p: SquarePayment) => void }) {
  const [amount, setAmount] = useState('');
  React.useEffect(() => {
    if (item) setAmount(item.suggestedAmount ? String(item.suggestedAmount) : '');
  }, [item]);

  const m = useMutation({
    mutationFn: () => squareService.chargeWorkOrder(item!.workOrderId, Number(amount)),
    onSuccess: onDone,
  });
  const valid = Number(amount) > 0;

  return (
    <Dialog open={!!item} onClose={m.isPending ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontWeight: 800 }}>Approve and charge</DialogTitle>
      <DialogContent>
        {item && (
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            <Box>
              <Typography sx={{ fontWeight: 700 }}>{item.title}</Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {item.rental} · {item.tenant?.name ?? 'Tenant'}
              </Typography>
            </Box>
            {item.cardOnFile ? (
              <Alert severity="info">
                Charges {item.cardOnFile.brand ?? 'card'} ending {item.cardOnFile.last4} through Square. If the card is declined, Square emails the tenant an
                invoice with a pay link automatically.
              </Alert>
            ) : (
              <Alert severity="warning">No card on file. Square will email the tenant an invoice with a pay link instead.</Alert>
            )}
            {m.isError && <Alert severity="error">{apiErrorMessage(m.error, 'The charge failed.')}</Alert>}
            <TextField
              label="Amount"
              type="number"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
              inputProps={{ min: 0.01, step: 0.01 }}
              helperText="Pre-filled from the job's actual or estimated cost."
              fullWidth
              autoFocus
            />
          </Stack>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button onClick={onClose} disabled={m.isPending}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => m.mutate()} disabled={!valid || m.isPending} data-testid="confirm-charge">
          {m.isPending ? 'Charging…' : `Charge ${valid ? money(Number(amount), 2) : ''}`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function ReadyToChargeTab({ notify }: { notify: (msg: string, severity?: 'success' | 'warning' | 'error') => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['square-ready'], queryFn: squareService.readyToCharge });
  const [selected, setSelected] = useState<ReadyToCharge | null>(null);

  if (q.isLoading) return <Loading />;
  if (q.isError) return <ErrorNote text={apiErrorMessage(q.error, 'Could not load work orders.')} onRetry={() => q.refetch()} />;
  const rows = q.data ?? [];

  return (
    <>
      {rows.length === 0 ? (
        <EmptyState title="Nothing to charge" text="Completed work orders appear here until they are charged through Square." />
      ) : (
        <Stack divider={<Divider flexItem />} spacing={1.5}>
          {rows.map((r) => (
            <Stack key={r.workOrderId} direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={1.5}>
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontWeight: 700 }}>{r.title}</Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {r.rental} · {r.tenant?.name ?? 'Tenant'} · completed {fmtDate(r.completedAt)}
                </Typography>
                <Stack direction="row" spacing={1} sx={{ mt: 0.75 }} useFlexGap flexWrap="wrap">
                  {r.cardOnFile ? (
                    <Chip size="small" variant="outlined" color="success" label={`${r.cardOnFile.brand ?? 'Card'} •••• ${r.cardOnFile.last4}`} />
                  ) : (
                    <Chip size="small" variant="outlined" color="warning" label="No card on file → invoice" />
                  )}
                  {r.previousAttempt && <Chip size="small" color="error" label={`Last attempt ${r.previousAttempt.status.toLowerCase()}`} />}
                </Stack>
              </Box>
              <Stack direction="row" spacing={1.5} alignItems="center" sx={{ flexShrink: 0 }}>
                <Typography sx={{ fontWeight: 800 }}>{r.suggestedAmount ? money(r.suggestedAmount, 2) : '—'}</Typography>
                <Button variant="contained" size="small" onClick={() => setSelected(r)} data-testid="charge-work-order">
                  Approve & charge
                </Button>
              </Stack>
            </Stack>
          ))}
        </Stack>
      )}
      <ChargeDialog
        item={selected}
        onClose={() => setSelected(null)}
        onDone={(p) => {
          setSelected(null);
          qc.invalidateQueries({ queryKey: ['square-ready'] });
          qc.invalidateQueries({ queryKey: ['square-payments'] });
          qc.invalidateQueries({ queryKey: ['square-overview'] });
          if (p.status === 'COMPLETED') notify(`Charged ${money(p.amount, 2)} through Square.`);
          else if (p.status === 'INVOICED') notify(`${p.failureReason ?? 'Card not charged'}. Square invoice sent with a pay link.`, 'warning');
          else notify(p.failureReason ?? 'The charge did not go through.', 'error');
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// All payments
// ---------------------------------------------------------------------------

function RefundDialog({ payment, onClose, onDone }: { payment: SquarePayment | null; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  React.useEffect(() => {
    if (payment) {
      setAmount(String((payment.amount - payment.refunded).toFixed(2)));
      setReason('');
    }
  }, [payment]);
  const m = useMutation({ mutationFn: () => squareService.refund(payment!.id, Number(amount), reason || undefined), onSuccess: onDone });

  return (
    <Dialog open={!!payment} onClose={m.isPending ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ fontWeight: 800 }}>Refund through Square</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          {m.isError && <Alert severity="error">{apiErrorMessage(m.error, 'Refund failed.')}</Alert>}
          <TextField
            label="Amount"
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
            fullWidth
          />
          <TextField label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} fullWidth />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button onClick={onClose} disabled={m.isPending}>
          Cancel
        </Button>
        <Button color="error" variant="contained" onClick={() => m.mutate()} disabled={!(Number(amount) > 0) || m.isPending}>
          {m.isPending ? 'Refunding…' : 'Refund'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function PaymentsTab({ notify }: { notify: (msg: string, severity?: 'success' | 'warning' | 'error') => void }) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const kind = params.get('kind') ?? '';
  const needsAttention = params.get('needsAttention') === 'true';
  const [page, setPage] = useState(1);
  const [refunding, setRefunding] = useState<SquarePayment | null>(null);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setPage(1);
  };

  const q = useQuery({
    queryKey: ['square-payments', page, status, kind, needsAttention],
    queryFn: () => squareService.payments({ page, limit: 20, status: status || undefined, kind: kind || undefined, needsAttention: needsAttention || undefined }),
    placeholderData: keepPreviousData,
  });

  const resolve = useMutation({
    mutationFn: (id: string) => squareService.resolve(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['square-payments'] });
      qc.invalidateQueries({ queryKey: ['square-overview'] });
      notify('Marked as handled.');
    },
  });

  const rows = q.data?.data ?? [];
  const pages = Math.max(1, Math.ceil((q.data?.total ?? 0) / 20));

  return (
    <>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mb: 2 }} alignItems={{ sm: 'center' }}>
        <TextField select size="small" label="Status" value={status} onChange={(e) => setFilter('status', e.target.value)} sx={{ minWidth: 160 }}>
          <MenuItem value="">All</MenuItem>
          {['COMPLETED', 'INVOICED', 'PENDING', 'FAILED', 'REFUNDED', 'CANCELED'].map((s) => (
            <MenuItem key={s} value={s}>
              {s.charAt(0) + s.slice(1).toLowerCase()}
            </MenuItem>
          ))}
        </TextField>
        <TextField select size="small" label="Type" value={kind} onChange={(e) => setFilter('kind', e.target.value)} sx={{ minWidth: 140 }}>
          <MenuItem value="">All</MenuItem>
          <MenuItem value="REPAIR">Repairs</MenuItem>
          <MenuItem value="RENT">Rent</MenuItem>
        </TextField>
        <FormControlLabel
          control={<Switch checked={needsAttention} onChange={(e) => setFilter('needsAttention', e.target.checked ? 'true' : '')} />}
          label="Needs attention only"
        />
      </Stack>

      {q.isLoading ? (
        <Loading />
      ) : q.isError ? (
        <ErrorNote text={apiErrorMessage(q.error, 'Could not load Square payments.')} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title="No Square payments" text="Repair charges and rent invoices appear here." />
      ) : (
        <Stack divider={<Divider flexItem />} spacing={1.5} data-testid="square-payments-list">
          {rows.map((p) => (
            <Stack key={p.id} direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" spacing={1.5}>
              <Box sx={{ minWidth: 0 }}>
                <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                  <Typography sx={{ fontWeight: 700 }}>{p.kind === 'RENT' ? `Rent ${p.period ?? ''}` : p.workOrder ?? 'Repair'}</Typography>
                  <StatusChip status={p.status} />
                  {p.needsAttention && <Chip size="small" color="error" variant="outlined" label="Needs attention" />}
                </Stack>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {p.payer?.name ?? 'Tenant'} · {p.rental} · {fmtDate(p.completedAt ?? p.createdAt)}
                </Typography>
                {p.failureReason && (
                  <Typography variant="body2" sx={{ color: 'error.main' }}>
                    {p.failureReason}
                  </Typography>
                )}
                <Stack direction="row" spacing={2} sx={{ mt: 0.5 }}>
                  {p.invoiceUrl && (
                    <Link href={p.invoiceUrl} target="_blank" rel="noopener" variant="body2">
                      Square invoice
                    </Link>
                  )}
                  {p.receiptUrl && (
                    <Link href={p.receiptUrl} target="_blank" rel="noopener" variant="body2">
                      Receipt
                    </Link>
                  )}
                </Stack>
              </Box>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ flexShrink: 0 }}>
                <Box sx={{ textAlign: 'right', mr: 1 }}>
                  <Typography sx={{ fontWeight: 800 }}>{money(p.amount, 2)}</Typography>
                  {p.refunded > 0 && (
                    <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                      {money(p.refunded, 2)} refunded
                    </Typography>
                  )}
                </Box>
                {p.status === 'COMPLETED' && (
                  <Button size="small" variant="outlined" onClick={() => setRefunding(p)}>
                    Refund
                  </Button>
                )}
                {p.needsAttention && (
                  <Button size="small" onClick={() => resolve.mutate(p.id)} disabled={resolve.isPending}>
                    Mark handled
                  </Button>
                )}
              </Stack>
            </Stack>
          ))}
        </Stack>
      )}
      {pages > 1 && (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2.5 }}>
          <Pagination count={pages} page={page} onChange={(_, v) => setPage(v)} size="small" />
        </Box>
      )}
      <RefundDialog
        payment={refunding}
        onClose={() => setRefunding(null)}
        onDone={() => {
          setRefunding(null);
          qc.invalidateQueries({ queryKey: ['square-payments'] });
          qc.invalidateQueries({ queryKey: ['square-overview'] });
          notify('Refund sent through Square.');
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Rent invoices
// ---------------------------------------------------------------------------

interface LeaseRow {
  id: string;
  tenantName: string | null;
  rentAmount: number;
  status: string;
  Rental?: { title: string } | null;
}

function RentTab({ notify }: { notify: (msg: string, severity?: 'success' | 'warning' | 'error') => void }) {
  const qc = useQueryClient();
  const [period, setPeriod] = useState(currentPeriod());
  const leases = useQuery({
    queryKey: ['square-rent-leases'],
    queryFn: async () => (await api.get<{ data: LeaseRow[] }>('/leases', { params: { page: 1, limit: 100, status: 'ACTIVE' } })).data.data,
  });
  const rentPayments = useQuery({
    queryKey: ['square-payments', 'rent', period],
    queryFn: () => squareService.payments({ kind: 'RENT', limit: 100 }),
  });
  const invoiced = useMemo(() => {
    const map = new Map<string, SquarePayment>();
    for (const p of rentPayments.data?.data ?? []) if (p.period === period && p.leaseId) map.set(p.leaseId, p);
    return map;
  }, [rentPayments.data, period]);

  const m = useMutation({
    mutationFn: (leaseId: string) => squareService.rentInvoice(leaseId, period),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['square-payments'] });
      qc.invalidateQueries({ queryKey: ['square-overview'] });
      if (p.status === 'FAILED') notify(p.failureReason ?? 'Invoice failed.', 'error');
      else notify(`Square invoice ${p.autopay ? 'scheduled for autopay' : 'emailed'} for ${money(p.amount, 2)}.`);
    },
    onError: (e) => notify(apiErrorMessage(e, 'Invoice failed.'), 'error'),
  });

  if (leases.isLoading) return <Loading />;
  if (leases.isError) return <ErrorNote text="Could not load leases." onRetry={() => leases.refetch()} />;
  const rows = leases.data ?? [];

  return (
    <>
      <Alert severity="info" sx={{ mb: 2 }}>
        Rent invoices are created automatically every day for the current month (Vercel Cron). Tenants with a card on file are charged by Square autopay on the due
        date; others get an emailed pay link. You can also send one by hand here.
      </Alert>
      <TextField label="Month" type="month" size="small" value={period} onChange={(e) => setPeriod(e.target.value)} sx={{ mb: 2 }} InputLabelProps={{ shrink: true }} />
      {rows.length === 0 ? (
        <EmptyState title="No active leases" />
      ) : (
        <Stack divider={<Divider flexItem />} spacing={1.5}>
          {rows.map((l) => {
            const inv = invoiced.get(l.id);
            return (
              <Stack key={l.id} direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={1}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 700 }}>{l.tenantName ?? 'Tenant'}</Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {l.Rental?.title} · {money(l.rentAmount, 2)}/month
                  </Typography>
                </Box>
                <Stack direction="row" spacing={1} alignItems="center">
                  {inv && <StatusChip status={inv.status} />}
                  {inv?.invoiceUrl && (
                    <Link href={inv.invoiceUrl} target="_blank" rel="noopener" variant="body2">
                      View
                    </Link>
                  )}
                  {(!inv || inv.status === 'FAILED') && (
                    <Button size="small" variant="outlined" onClick={() => m.mutate(l.id)} disabled={m.isPending}>
                      Send invoice
                    </Button>
                  )}
                </Stack>
              </Stack>
            );
          })}
        </Stack>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Locations (admin)
// ---------------------------------------------------------------------------

function LocationsTab({ notify }: { notify: (msg: string, severity?: 'success' | 'warning' | 'error') => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['square-locations'], queryFn: squareService.locations });
  const m = useMutation({
    mutationFn: ({ rentalId, loc }: { rentalId: string; loc: string | null }) => squareService.setRentalLocation(rentalId, loc),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['square-locations'] });
      notify('Square location updated.');
    },
    onError: (e) => notify(apiErrorMessage(e, 'Update failed.'), 'error'),
  });

  if (q.isLoading) return <Loading />;
  if (q.isError || !q.data) return <ErrorNote text={apiErrorMessage(q.error, 'Could not load Square locations.')} onRetry={() => q.refetch()} />;
  const { locations, rentals, defaultLocationId } = q.data;
  const label = (id: string | null) => locations.find((l) => l.id === id)?.name ?? id ?? '—';

  return (
    <>
      <Alert severity="info" sx={{ mb: 2 }}>
        Each property collects into a Square location. Properties left on “Default” use {label(defaultLocationId)} (SQUARE_LOCATION_ID). Adding a property is a
        setting here, not new code.
      </Alert>
      <Stack divider={<Divider flexItem />} spacing={1.25}>
        {rentals.map((r) => (
          <Stack key={r.id} direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={1}>
            <Typography sx={{ fontWeight: 600 }}>{r.title}</Typography>
            <TextField
              select
              size="small"
              value={r.squareLocationId ?? ''}
              onChange={(e) => m.mutate({ rentalId: r.id, loc: e.target.value || null })}
              sx={{ minWidth: 240 }}
              disabled={m.isPending}
            >
              <MenuItem value="">Default ({label(defaultLocationId)})</MenuItem>
              {locations.map((l) => (
                <MenuItem key={l.id} value={l.id}>
                  {l.name}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
        ))}
      </Stack>
    </>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

const SquarePayments: React.FC = () => {
  const { user } = useAuth() as any;
  const isAdmin = String(user?.role ?? '').toUpperCase() === 'ADMIN';
  const [params] = useSearchParams();
  const initialTab = params.get('status') || params.get('needsAttention') || params.get('kind') ? 1 : 0;
  const [tab, setTab] = useState(initialTab);
  const [toast, setToast] = useState<{ msg: string; severity: 'success' | 'warning' | 'error' } | null>(null);
  const notify = (msg: string, severity: 'success' | 'warning' | 'error' = 'success') => setToast({ msg, severity });

  return (
    <PageShell>
      <PageHeader title="Square payments" subtitle="Charge completed repairs, send rent invoices, refund and resolve exceptions." />
      <SquarePaymentsPanel />
      <Card>
        <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="scrollable" allowScrollButtonsMobile sx={{ px: 1, borderBottom: '1px solid var(--color-border-default)' }}>
          <Tab label="Ready to charge" />
          <Tab label="All payments" />
          <Tab label="Rent invoices" />
          {isAdmin && <Tab label="Locations" />}
        </Tabs>
        <CardContent sx={{ p: { xs: 2, md: 2.5 } }}>
          {tab === 0 && <ReadyToChargeTab notify={notify} />}
          {tab === 1 && <PaymentsTab notify={notify} />}
          {tab === 2 && <RentTab notify={notify} />}
          {tab === 3 && isAdmin && <LocationsTab notify={notify} />}
        </CardContent>
      </Card>
      <Snackbar open={!!toast} autoHideDuration={6000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {toast ? (
          <Alert severity={toast.severity} variant="filled" onClose={() => setToast(null)}>
            {toast.msg}
          </Alert>
        ) : undefined}
      </Snackbar>
    </PageShell>
  );
};

export default SquarePayments;
