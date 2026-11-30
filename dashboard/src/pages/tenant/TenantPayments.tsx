import React, { useState } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { Box, Button, Card, CardContent, Divider, Pagination, Stack, Typography } from '@mui/material';
import squareService from '../../services/squareService';
import CardOnFile from '../../components/square/CardOnFile';
import { SquareMark } from '../../components/square/SquarePaymentsPanel';
import tenantPortalService from '../../services/tenantPortalService';
import {
  EmptyState,
  ErrorNote,
  ListRow,
  Loading,
  PageHeader,
  PageShell,
  SectionCard,
  StatusChip,
  fmtDate,
  money,
  pretty,
} from '../../components/portal/PortalUI';

const PAGE_SIZE = 12;

const TenantPayments: React.FC = () => {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['tenant-payments', page, PAGE_SIZE],
    queryFn: () => tenantPortalService.getPayments(page, PAGE_SIZE),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const payments = q.data?.data ?? [];
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const square = useQuery({ queryKey: ['square-my-payments'], queryFn: squareService.myPayments, retry: false });
  const squareRows = square.data ?? [];

  const paidOnPage = payments
    .filter((p) => String(p.status).toUpperCase() === 'COMPLETED')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  return (
    <PageShell>
      <PageHeader title="Payments" subtitle="Your card on file, Square invoices and rent history." />

      <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', lg: '2fr 3fr' }, mb: 2.5 }}>
        <SectionCard title="Card on file">
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
            <SquareMark size={20} />
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Payments are processed securely by Square.
            </Typography>
          </Stack>
          <CardOnFile />
        </SectionCard>
        <SectionCard title="Repairs & invoices">
          {square.isLoading ? (
            <Loading />
          ) : squareRows.length === 0 ? (
            <EmptyState title="Nothing to pay" text="Repair charges and Square rent invoices will show up here." />
          ) : (
            <Stack divider={<Divider flexItem />} spacing={1.5} data-testid="tenant-square-payments">
              {squareRows.map((p) => (
                <ListRow
                  key={p.id}
                  primary={
                    <>
                      {money(p.amount, 2)}{' '}
                      <Typography component="span" variant="body2" sx={{ color: 'text.secondary', fontWeight: 500 }}>
                        · {p.kind === 'RENT' ? `Rent ${p.period ?? ''}` : p.workOrder ?? 'Repair'}
                      </Typography>
                    </>
                  }
                  secondary={[p.rental, fmtDate(p.completedAt ?? p.createdAt), p.autopay ? 'Autopay' : null].filter(Boolean).join(' · ')}
                  right={
                    <Stack direction="row" spacing={1} alignItems="center">
                      {p.status === 'INVOICED' && p.invoiceUrl && (
                        <Button size="small" variant="contained" href={p.invoiceUrl} target="_blank" rel="noopener">
                          Pay
                        </Button>
                      )}
                      {p.receiptUrl && (
                        <Button size="small" href={p.receiptUrl} target="_blank" rel="noopener">
                          Receipt
                        </Button>
                      )}
                      <StatusChip status={p.status} />
                    </Stack>
                  }
                />
              ))}
            </Stack>
          )}
        </SectionCard>
      </Box>

      <Card>
        <CardContent sx={{ p: { xs: 2, md: 2.5 } }}>
          {q.isLoading ? (
            <Loading />
          ) : q.isError ? (
            <ErrorNote text="Could not load your payments." onRetry={() => q.refetch()} />
          ) : payments.length === 0 ? (
            <EmptyState title="No payments yet" text="When you pay rent, each payment will be listed here." />
          ) : (
            <>
              <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
                {total} payment{total === 1 ? '' : 's'} · {money(paidOnPage, 2)} paid on this page
              </Typography>
              <Stack divider={<Divider flexItem />} spacing={1.5} data-testid="tenant-payments-list">
                {payments.map((p) => (
                  <ListRow
                    key={p.id}
                    primary={
                      <>
                        {money(p.amount, 2)}{' '}
                        <Typography component="span" variant="body2" sx={{ color: 'text.secondary', fontWeight: 500 }}>
                          · {fmtDate(p.paymentDate)}
                        </Typography>
                      </>
                    }
                    secondary={[p.notes || p.leaseDetails, p.paymentMethod ? pretty(p.paymentMethod) : null]
                      .filter(Boolean)
                      .join(' · ')}
                    right={<StatusChip status={p.status} />}
                  />
                ))}
              </Stack>
              {pages > 1 && (
                <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2.5 }}>
                  <Pagination count={pages} page={page} onChange={(_, v) => setPage(v)} size="small" />
                </Box>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </PageShell>
  );
};

export default TenantPayments;
