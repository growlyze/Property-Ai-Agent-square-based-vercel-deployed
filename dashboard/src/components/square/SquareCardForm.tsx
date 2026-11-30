import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import LockIcon from '@mui/icons-material/Lock';
import squareService, { SquareCard, SquareConfig } from '../../services/squareService';
import { apiErrorMessage } from '../../services/workOrderService';

/**
 * Square Web Payments SDK card form. The card number goes straight from the
 * browser to Square (iframe); we receive a one-time token and save it as a card
 * on file through POST /api/square/me/cards. No card data touches our servers.
 */

declare global {
  interface Window {
    Square?: any;
  }
}

const sdkPromises: Record<string, Promise<void>> = {};

function loadSquareSdk(src: string): Promise<void> {
  if (window.Square) return Promise.resolve();
  if (!sdkPromises[src]) {
    sdkPromises[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        delete sdkPromises[src];
        reject(new Error('Could not load the Square payment form.'));
      };
      document.head.appendChild(s);
    });
  }
  return sdkPromises[src];
}

export const useSquareConfig = () =>
  useQuery({ queryKey: ['square-config'], queryFn: squareService.config, staleTime: 10 * 60_000, retry: false });

interface Props {
  onSaved: (card: SquareCard) => void;
  onCancel?: () => void;
  submitLabel?: string;
  /** Show the sandbox test card hint. */
  showSandboxHint?: boolean;
}

export default function SquareCardForm({ onSaved, onCancel, submitLabel = 'Save card', showSandboxHint = true }: Props) {
  const cfg = useSquareConfig();
  const containerId = useRef(`sq-card-${Math.random().toString(36).slice(2)}`).current;
  const cardRef = useRef<any>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const c: SquareConfig | undefined = cfg.data;
    if (!c?.enabled || !c.applicationId || !c.locationId) return;
    let cancelled = false;

    (async () => {
      try {
        await loadSquareSdk(c.sdkUrl);
        if (cancelled) return;
        const payments = window.Square.payments(c.applicationId, c.locationId);
        const card = await payments.card();
        if (cancelled) {
          card.destroy?.();
          return;
        }
        await card.attach(`#${containerId}`);
        cardRef.current = card;
        setReady(true);
      } catch (e) {
        if (!cancelled) setError((e as Error).message || 'Could not load the Square payment form.');
      }
    })();

    return () => {
      cancelled = true;
      cardRef.current?.destroy?.();
      cardRef.current = null;
    };
  }, [cfg.data, containerId]);

  const submit = async () => {
    if (!cardRef.current) return;
    setBusy(true);
    setError(null);
    try {
      const result = await cardRef.current.tokenize();
      if (result.status !== 'OK') {
        const msg = result.errors?.map((e: any) => e.message).join(' ') || 'Check the card details and try again.';
        throw new Error(msg);
      }
      const saved = await squareService.saveCard(result.token);
      onSaved(saved);
    } catch (e) {
      setError(apiErrorMessage(e, (e as Error).message || 'Could not save the card.'));
    } finally {
      setBusy(false);
    }
  };

  if (cfg.isLoading) {
    return (
      <Box sx={{ py: 2, display: 'grid', placeItems: 'center' }}>
        <CircularProgress size={24} />
      </Box>
    );
  }
  if (cfg.isError || !cfg.data?.enabled) {
    return <Alert severity="info">Card payments are not set up yet. Your property manager will contact you about payment.</Alert>;
  }

  return (
    <Box>
      {error && (
        <Alert severity="error" sx={{ mb: 1.5 }}>
          {error}
        </Alert>
      )}
      <Box id={containerId} sx={{ minHeight: 90 }} data-testid="square-card-container" />
      {!ready && !error && (
        <Stack direction="row" spacing={1} alignItems="center" sx={{ color: 'text.secondary', mb: 1 }}>
          <CircularProgress size={16} />
          <Typography variant="body2">Loading secure card form…</Typography>
        </Stack>
      )}
      <Stack direction="row" spacing={0.75} alignItems="center" sx={{ color: 'text.secondary', mb: 1.5 }}>
        <LockIcon sx={{ fontSize: 16 }} />
        <Typography variant="caption">
          Secured by Square. Your card is saved with Square and only charged after the work is done and approved.
        </Typography>
      </Stack>
      {showSandboxHint && cfg.data.environment === 'sandbox' && (
        <Alert severity="info" sx={{ mb: 1.5 }}>
          Sandbox mode: use test card 4111 1111 1111 1111, any future expiry, CVV 111, ZIP 12345.
        </Alert>
      )}
      <Stack direction="row" spacing={1} justifyContent="flex-end">
        {onCancel && (
          <Button onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
        <Button variant="contained" onClick={submit} disabled={!ready || busy} data-testid="square-save-card">
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </Stack>
    </Box>
  );
}
