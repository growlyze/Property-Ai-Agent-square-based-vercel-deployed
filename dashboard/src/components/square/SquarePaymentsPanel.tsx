import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, Card, CardContent, Chip, Divider, Skeleton, Stack, Typography } from '@mui/material';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import squareService from '../../services/squareService';
import { money } from '../portal/PortalUI';

/** Square's mark: a rounded square inside a rounded square. */
export function SquareMark({ size = 28 }: { size?: number }) {
  return (
    <Box
      aria-hidden
      sx={{
        width: size,
        height: size,
        borderRadius: `${size * 0.22}px`,
        bgcolor: '#000',
        display: 'grid',
        placeItems: 'center',
        flexShrink: 0,
      }}
    >
      <Box sx={{ width: size * 0.5, height: size * 0.5, borderRadius: `${size * 0.09}px`, border: `${Math.max(2, size * 0.1)}px solid #fff` }} />
    </Box>
  );
}

function Stat({ label, value, sub, tone = 'default', to }: { label: string; value: React.ReactNode; sub?: string; tone?: 'default' | 'alert'; to?: string }) {
  const content = (
    <Box sx={{ p: 1.75, borderRadius: '12px', border: '1px solid var(--color-border-default)', height: '100%', bgcolor: tone === 'alert' ? 'rgba(229, 57, 53, 0.06)' : 'transparent' }}>
      <Typography variant="body2" sx={{ color: 'text.secondary', fontWeight: 600 }}>
        {label}
      </Typography>
      <Typography sx={{ fontSize: '1.5rem', fontWeight: 800, lineHeight: 1.2, color: tone === 'alert' ? 'error.main' : 'text.primary' }}>{value}</Typography>
      {sub && (
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {sub}
        </Typography>
      )}
    </Box>
  );
  return to ? (
    <Box component={RouterLink} to={to} sx={{ color: 'inherit', textDecoration: 'none', display: 'block' }}>
      {content}
    </Box>
  ) : (
    content
  );
}

/**
 * Admin dashboard card: "Payment source: Square" with live Square totals and
 * the counter of payments that need a person to act.
 */
export default function SquarePaymentsPanel() {
  const q = useQuery({ queryKey: ['square-overview'], queryFn: squareService.overview, refetchInterval: 60_000, retry: false });

  return (
    <Card sx={{ mb: 2.5 }} data-testid="square-payments-panel">
      <CardContent sx={{ p: 2.5 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ xs: 'flex-start', sm: 'center' }} spacing={1.5} sx={{ mb: 2 }}>
          <Stack direction="row" spacing={1.5} alignItems="center">
            <SquareMark />
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 800, lineHeight: 1.2 }}>
                Payment source: Square
              </Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Cards on file, repair charges, rent invoices and refunds all run through Square.
              </Typography>
            </Box>
          </Stack>
          {q.data && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Chip size="small" label={q.data.provider.environment === 'production' ? 'Live' : 'Sandbox'} color={q.data.provider.environment === 'production' ? 'success' : 'warning'} />
              <Chip
                size="small"
                icon={q.data.provider.configured ? <CheckCircleIcon /> : <ErrorOutlineIcon />}
                label={q.data.provider.configured ? 'Connected' : 'Not configured'}
                color={q.data.provider.configured ? 'success' : 'error'}
                variant="outlined"
              />
              {q.data.provider.currency && <Chip size="small" label={q.data.provider.currency} variant="outlined" />}
              <Chip size="small" label={q.data.provider.webhooksConfigured ? 'Webhooks on' : 'Webhooks off'} variant="outlined" />
            </Stack>
          )}
        </Stack>

        {q.isLoading ? (
          <Skeleton variant="rounded" height={88} />
        ) : q.isError || !q.data ? (
          <Alert severity="warning">Square payment data is unavailable right now.</Alert>
        ) : (
          <>
            {!q.data.provider.configured && (
              <Alert severity="warning" sx={{ mb: 2 }}>
                Square is not connected. Set SQUARE_ACCESS_TOKEN, SQUARE_APPLICATION_ID and SQUARE_LOCATION_ID in the environment.
              </Alert>
            )}
            <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' } }}>
              <Stat label="Collected this month" value={money(q.data.collectedThisMonth)} sub={`${q.data.collectedCount} Square payment${q.data.collectedCount === 1 ? '' : 's'}`} />
              <Stat label="Open invoices" value={money(q.data.outstandingInvoices.amount)} sub={`${q.data.outstandingInvoices.count} awaiting payment`} to="/square-payments?status=INVOICED" />
              <Stat label="Ready to charge" value={String(q.data.readyToCharge)} sub="Completed work orders" to="/square-payments" />
              <Stat
                label="Needs attention"
                value={String(q.data.needsAttention)}
                sub={q.data.needsAttention ? 'Declines, unpaid or errors' : 'All clear'}
                tone={q.data.needsAttention ? 'alert' : 'default'}
                to="/square-payments?needsAttention=true"
              />
            </Box>

            {q.data.recent.length > 0 && (
              <>
                <Divider sx={{ my: 2 }} />
                <Stack spacing={1}>
                  {q.data.recent.slice(0, 4).map((p) => (
                    <Stack key={p.id} direction="row" justifyContent="space-between" alignItems="center" spacing={1.5}>
                      <Typography variant="body2" noWrap sx={{ minWidth: 0 }}>
                        <strong>{p.kind === 'RENT' ? 'Rent' : 'Repair'}</strong> · {p.payer?.name ?? 'Tenant'} · {p.rental}
                      </Typography>
                      <Stack direction="row" spacing={1} alignItems="center" sx={{ flexShrink: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 700 }}>
                          {money(p.amount, 2)}
                        </Typography>
                        <Chip size="small" label={p.status.toLowerCase()} color={p.status === 'COMPLETED' ? 'success' : p.status === 'FAILED' ? 'error' : p.status === 'INVOICED' ? 'warning' : 'default'} />
                      </Stack>
                    </Stack>
                  ))}
                </Stack>
              </>
            )}
          </>
        )}

        <Stack direction="row" justifyContent="flex-end" sx={{ mt: 2 }}>
          <Button component={RouterLink} to="/square-payments" endIcon={<ArrowForwardIcon />} size="small">
            Open Square payments
          </Button>
        </Stack>
      </CardContent>
    </Card>
  );
}
