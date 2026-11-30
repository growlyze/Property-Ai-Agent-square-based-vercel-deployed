import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Box, Button, Chip, Dialog, DialogContent, DialogTitle, Divider, Stack, Typography } from '@mui/material';
import CreditCardIcon from '@mui/icons-material/CreditCard';
import squareService from '../../services/squareService';
import SquareCardForm, { useSquareConfig } from './SquareCardForm';
import { Loading } from '../portal/PortalUI';
import { apiErrorMessage } from '../../services/workOrderService';

export const useMyCards = () => useQuery({ queryKey: ['square-my-cards'], queryFn: squareService.myCards, retry: false });

/** The signed-in tenant's Square cards on file, with add / replace / remove. */
export default function CardOnFile() {
  const qc = useQueryClient();
  const cfg = useSquareConfig();
  const cards = useMyCards();
  const [adding, setAdding] = useState(false);
  const remove = useMutation({
    mutationFn: (id: string) => squareService.removeCard(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['square-my-cards'] }),
  });

  if (cards.isLoading || cfg.isLoading) return <Loading />;
  const list = cards.data ?? [];

  return (
    <Box>
      {remove.isError && (
        <Alert severity="error" sx={{ mb: 1.5 }}>
          {apiErrorMessage(remove.error, 'Could not remove the card.')}
        </Alert>
      )}
      {list.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
          No card saved. Save one so repairs are charged automatically once they’re done, and rent can autopay.
        </Typography>
      ) : (
        <Stack divider={<Divider flexItem />} spacing={1.25} sx={{ mb: 1.5 }}>
          {list.map((c) => (
            <Stack key={c.id} direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
              <Stack direction="row" spacing={1.25} alignItems="center">
                <CreditCardIcon sx={{ color: 'text.secondary' }} />
                <Box>
                  <Typography sx={{ fontWeight: 700 }}>
                    {(c.brand ?? 'Card').replace(/_/g, ' ')} •••• {c.last4}
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                    Expires {String(c.expMonth).padStart(2, '0')}/{c.expYear}
                  </Typography>
                </Box>
                {c.isDefault && <Chip size="small" label="Default" color="primary" variant="outlined" />}
              </Stack>
              <Button size="small" color="error" onClick={() => remove.mutate(c.id)} disabled={remove.isPending}>
                Remove
              </Button>
            </Stack>
          ))}
        </Stack>
      )}
      {cfg.data?.enabled ? (
        <Button variant={list.length ? 'outlined' : 'contained'} onClick={() => setAdding(true)} data-testid="add-card">
          {list.length ? 'Replace card' : 'Save a card'}
        </Button>
      ) : (
        <Alert severity="info">Card payments are not set up yet.</Alert>
      )}

      <Dialog open={adding} onClose={() => setAdding(false)} fullWidth maxWidth="sm">
        <DialogTitle sx={{ fontWeight: 800 }}>Save a card with Square</DialogTitle>
        <DialogContent>
          <SquareCardForm
            onCancel={() => setAdding(false)}
            onSaved={() => {
              setAdding(false);
              qc.invalidateQueries({ queryKey: ['square-my-cards'] });
            }}
          />
        </DialogContent>
      </Dialog>
    </Box>
  );
}
