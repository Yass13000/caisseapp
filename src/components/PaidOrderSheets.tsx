// Fenêtres « Annuler » et « Corriger » d'une commande déjà payée (style Studio).
import React, { useState } from 'react';
import { StudioSheet, StudioCard, StudioRow, StudioButton, StudioChip, StudioNote, StudioSegmented } from '@/components/ui/studio';
import { PayBreakdown, allocateRefund, paymentBreakdown, euros, cancelPaidOrder, correctionErrorMessage } from '@/lib/paidOrderCorrection';

const SHEET_Z = 100050; // au-dessus de l'historique (z 99999)

const REASONS = ['Erreur', 'Client parti', 'Rupture', 'Geste client'];

/** Lignes « à rendre » d'un remboursement. */
const RefundRows: React.FC<{ refund: PayBreakdown }> = ({ refund }) => (
  <>
    {refund.cash > 0 && <StudioRow label="Rendre en espèces" value={euros(refund.cash)} />}
    {refund.card > 0 && <StudioRow label="Rembourser sur le TPE" value={euros(refund.card)} />}
    {refund.tr > 0 && <StudioRow label="Titres resto" value={euros(refund.tr)} />}
  </>
);

export const CancelPaidOrderSheet: React.FC<{
  order: any;
  restaurantId: string;
  staffName: string | null;
  onClose: () => void;
  onDone: (result: { refund: PayBreakdown; reason: string }) => void;
}> = ({ order, restaurantId, staffName, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const paid = paymentBreakdown(order);
  const refund = allocateRefund(paid, paid.cash + paid.card + paid.tr);
  const number = order?.order_number || String(order?.id ?? '').slice(0, 4);

  const confirm = async () => {
    if (busy || !reason) return;
    setBusy(true);
    setError('');
    try {
      await cancelPaidOrder({ orderId: order.id, restaurantId, reason, staff: staffName, refund });
      onDone({ refund, reason });
    } catch (e) {
      setError(correctionErrorMessage(e));
      setBusy(false);
    }
  };

  return (
    <StudioSheet
      open
      zIndex={SHEET_Z}
      title={`Annuler ${number}`}
      onClose={busy ? undefined : onClose}
      footer={
        <>
          <StudioButton onClick={onClose} disabled={busy}>Retour</StudioButton>
          <StudioButton variant="danger" onClick={confirm} disabled={busy || !reason}>{busy ? 'Annulation…' : 'Annuler'}</StudioButton>
        </>
      }
    >
      <StudioCard>
        <StudioRow label="Montant" value={euros(paid.cash + paid.card + paid.tr)} />
        <RefundRows refund={refund} />
      </StudioCard>
      <div className="flex flex-col gap-3">
        <span className="text-[13px] font-medium px-1" style={{ color: 'var(--st-text-3)' }}>Motif</span>
        <div className="flex flex-wrap gap-2">
          {REASONS.map(r => <StudioChip key={r} label={r} selected={reason === r} onClick={() => !busy && setReason(r)} />)}
        </div>
      </div>
      {error && <StudioNote tone="danger">{error}</StudioNote>}
    </StudioSheet>
  );
};

export type DiffMethod = 'cash' | 'card';

export const CorrectionSheet: React.FC<{
  orderNumber: string;
  oldCents: number;
  newCents: number;
  paid: PayBreakdown;
  busy: boolean;
  error: string;
  /** Paiement CB de l'écart déjà accepté sur le TPE (la correction reste à enregistrer) */
  chargedCode: string | null;
  lockedMethod: DiffMethod | null;
  onClose: () => void;
  onConfirm: (method: DiffMethod | null) => void;
}> = ({ orderNumber, oldCents, newCents, paid, busy, error, chargedCode, lockedMethod, onClose, onConfirm }) => {
  const delta = newCents - oldCents;
  const [method, setMethod] = useState<DiffMethod>(lockedMethod || 'cash');
  const effective = lockedMethod || method;
  const refund = delta < 0 ? allocateRefund(paid, -delta) : null;
  const locked = busy || chargedCode !== null;

  const primaryLabel = busy ? 'Enregistrement…'
    : chargedCode !== null ? 'Réessayer'
    : delta > 0 ? `Encaisser ${euros(delta)}`
    : 'Valider';

  return (
    <StudioSheet
      open
      zIndex={SHEET_Z}
      title={`Correction ${orderNumber}`}
      onClose={busy ? undefined : onClose}
      footer={
        <>
          <StudioButton onClick={onClose} disabled={busy}>Retour</StudioButton>
          <StudioButton variant="primary" onClick={() => onConfirm(delta > 0 ? effective : null)} disabled={busy}>{primaryLabel}</StudioButton>
        </>
      }
    >
      <StudioCard>
        <StudioRow label="Avant" value={euros(oldCents)} />
        <StudioRow label="Après" value={euros(newCents)} />
        {delta > 0 && <StudioRow label="À encaisser" value={euros(delta)} tone="ok" />}
        {delta === 0 && <StudioRow label="Différence" value={euros(0)} />}
        {refund && <RefundRows refund={refund} />}
      </StudioCard>
      {delta > 0 && (
        <div className={locked ? 'pointer-events-none opacity-60' : ''}>
          <StudioSegmented<DiffMethod>
            options={[{ value: 'cash', label: 'Espèces' }, { value: 'card', label: 'Carte' }]}
            value={effective}
            onChange={setMethod}
          />
        </div>
      )}
      {chargedCode !== null && <StudioNote tone="warn">Carte acceptée, correction pas encore enregistrée</StudioNote>}
      {error && <StudioNote tone="danger">{error}</StudioNote>}
    </StudioSheet>
  );
};
