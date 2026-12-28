// Client fidèle à la caisse (style Studio) : code ou téléphone, solde, récompenses à offrir.
import React, { useEffect, useMemo, useState } from 'react';
import { StudioSheet, StudioKeypad, StudioCard, StudioRow, StudioButton, StudioNote, StudioSegmented, StudioSectionTitle } from '@/components/ui/studio';
import { findLoyaltyClient, loadRewardChoices, type LoyaltyClient, type RewardChoice } from '@/lib/loyaltyClient';

interface Props {
  open: boolean;
  restoId: string;
  client: LoyaltyClient | null;
  /** Points déjà pris par les récompenses du panier */
  pointsInCart: number;
  onClose: () => void;
  onLink: (client: LoyaltyClient) => void;
  onUnlink: () => void;
  onAddReward: (choice: RewardChoice, product: RewardChoice['products'][number]) => void;
}

type Mode = 'code' | 'phone';

export const LoyaltyClientSheet: React.FC<Props> = ({ open, restoId, client, pointsInCart, onClose, onLink, onUnlink, onAddReward }) => {
  const [mode, setMode] = useState<Mode>('code');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [canRetry, setCanRetry] = useState(false);
  const [choices, setChoices] = useState<RewardChoice[] | null>(null);

  const length = mode === 'code' ? 6 : 10;

  useEffect(() => {
    if (!open) { setValue(''); setError(''); setCanRetry(false); setBusy(false); }
  }, [open]);

  useEffect(() => {
    if (!open || !client || !restoId) return;
    let alive = true;
    setChoices(null);
    loadRewardChoices(restoId).then((c) => { if (alive) setChoices(c); }).catch(() => { if (alive) setChoices([]); });
    return () => { alive = false; };
  }, [open, client?.id, restoId]);

  const search = async (q: string) => {
    setBusy(true);
    setError('');
    setCanRetry(false);
    // Réseau coupé pendant la recherche : état d'erreur, jamais « introuvable »
    const res = await findLoyaltyClient(q, restoId).catch(() => ({ error: 'Recherche impossible', retry: true } as Awaited<ReturnType<typeof findLoyaltyClient>>));
    setBusy(false);
    if (res.client) { onLink(res.client); setValue(''); }
    else { setError(res.error || 'Client introuvable'); setCanRetry(res.retry === true); }
  };

  const onDigit = (d: string) => {
    if (busy || value.length >= length) return;
    const next = value + d;
    setValue(next);
    setError('');
    if (next.length === length) search(next);
  };

  const available = client ? Math.max(0, client.points - pointsInCart) : 0;
  const tiers = useMemo(() => (choices || []).slice().sort((a, b) => a.points - b.points), [choices]);

  if (!client) {
    return (
      <StudioSheet open={open} title="Client fidèle" onClose={onClose}>
        <StudioSegmented<Mode>
          options={[{ value: 'code', label: 'Code' }, { value: 'phone', label: 'Téléphone' }]}
          value={mode}
          onChange={(m) => { setMode(m); setValue(''); setError(''); }}
        />
        <div className="text-center text-[28px] font-semibold tabular-nums tracking-[0.08em] min-h-[40px]" style={{ color: value ? 'var(--st-text)' : 'var(--st-text-3)' }}>
          {value || (mode === 'code' ? '······' : '06 ·· ·· ·· ··')}
        </div>
        <StudioKeypad
          value={value}
          length={length}
          onDigit={onDigit}
          onClear={() => { setValue(''); setError(''); }}
          onBack={() => { setValue((v) => v.slice(0, -1)); setError(''); }}
        />
        {busy && <StudioNote>Recherche</StudioNote>}
        {error && <StudioNote tone="danger">{error}</StudioNote>}
        {error && canRetry && !busy && <StudioButton onClick={() => search(value)}>Réessayer</StudioButton>}
      </StudioSheet>
    );
  }

  return (
    <StudioSheet
      open={open}
      title={client.name}
      subtitle={`${available} points disponibles`}
      onClose={onClose}
      wide
      footer={
        <>
          <StudioButton variant="danger" onClick={onUnlink}>Retirer le client</StudioButton>
          <StudioButton variant="primary" onClick={onClose}>Terminé</StudioButton>
        </>
      }
    >
      <StudioCard>
        <StudioRow label="Code" value={client.code || '—'} />
        {client.phone && <StudioRow label="Téléphone" value={client.phone} />}
        <StudioRow label="Solde" value={`${client.points} pts`} />
        {pointsInCart > 0 && <StudioRow label="Dans le panier" value={`−${pointsInCart} pts`} />}
      </StudioCard>

      {choices === null && <StudioNote>Chargement des récompenses</StudioNote>}
      {choices && tiers.length === 0 && <StudioNote>Aucune récompense configurée</StudioNote>}
      {tiers.map((tier) => {
        const reachable = available >= tier.points;
        return (
          <div key={tier.tierId}>
            <StudioSectionTitle aside={`${tier.points} pts`}>{tier.label}</StudioSectionTitle>
            <StudioCard>
              {tier.products.map((p) => (
                <StudioRow
                  key={`${p.id}-${p.variantId || ''}`}
                  label={<span style={{ color: reachable ? 'var(--st-text)' : 'var(--st-text-3)' }}>{p.name}</span>}
                  value={reachable ? 'Offrir' : `Manque ${tier.points - available} pts`}
                  tone={reachable ? 'ok' : 'idle'}
                  onClick={reachable ? () => onAddReward(tier, p) : undefined}
                />
              ))}
            </StudioCard>
          </div>
        );
      })}
    </StudioSheet>
  );
};

export default LoyaltyClientSheet;
