// Avant d'encaisser une commande dont la carte a pu être débitée sur la borne : la caissière tranche.
// Commande sans alerte : aucun écran, on encaisse comme d'habitude.
import React, { useEffect, useState } from 'react';
import { StudioButton, StudioSheet } from '@/components/ui/studio';
import { alerteCarte, type AlerteCarte } from '@/lib/alerteCarte';

/** encaisser : faire payer. payee : enregistrer payée par carte, sans rien débiter. null : ne rien faire */
export type ChoixCarte = 'encaisser' | 'payee' | null;
interface Question { alerte: AlerteCarte; numero: string; total: number; ouverte: boolean; repondre: (c: ChoixCarte) => void }

let poser: ((q: Question) => void) | null = null;

/** ouverte : commande ouverte dans le ticket, peut-être modifiée ; « déjà payée » s'enregistre alors depuis la liste */
export const demanderCarte = (order: { comment?: unknown; order_number?: unknown; total_price?: unknown }, ouverte = false): Promise<ChoixCarte> => {
  const alerte = alerteCarte(order.comment);
  if (!alerte || !poser) return Promise.resolve('encaisser');
  return new Promise((repondre) => poser!({
    alerte, ouverte, repondre, numero: String(order.order_number || ''), total: Math.round(Number(order.total_price || 0) * 100),
  }));
};

const euros = (c: number) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

export const AlerteCarteGate: React.FC = () => {
  const [q, setQ] = useState<Question | null>(null);
  useEffect(() => {
    const moi = (n: Question) => setQ((avant) => { avant?.repondre(null); return n; });
    poser = moi;
    return () => { if (poser === moi) poser = null; };
  }, []);
  if (!q) return null;
  const choisir = (c: ChoixCarte) => { setQ(null); q.repondre(c); };
  const { type, centimes, ref } = q.alerte;
  const verifier = type === 'verifier';
  const memeMontant = centimes === q.total;
  const enregistrable = memeMontant && !q.ouverte;
  return (
    <StudioSheet
      open
      zIndex={1000002}
      title={verifier ? 'Carte débitée ?' : 'Déjà payée par carte'}
      subtitle={verifier ? `Cherchez ${euros(centimes)} sur le terminal de la borne` : `${euros(centimes)} débités sur la borne`}
      onClose={() => choisir(null)}
      footer={<>
        <StudioButton variant={verifier ? 'secondary' : 'danger'} className={enregistrable ? undefined : 'col-span-2'} onClick={() => choisir('encaisser')}>
          {verifier ? 'Non débitée' : 'Faire repayer'}
        </StudioButton>
        {enregistrable && <StudioButton variant="primary" onClick={() => choisir('payee')}>{verifier ? 'Oui, débitée' : 'Enregistrer payée'}</StudioButton>}
      </>}
    >
      <p className="text-[16px]" style={{ color: 'var(--st-text-2)' }}>
        {[q.numero && `Commande ${q.numero}`, verifier && `Référence client ${ref}`].filter(Boolean).join(' · ')}
      </p>
      {!memeMontant && <p className="text-[16px]" style={{ color: 'var(--st-warn)' }}>La commande fait maintenant {euros(q.total)}</p>}
      {q.ouverte && memeMontant && <p className="text-[16px]" style={{ color: 'var(--st-text-2)' }}>Si elle est payée, enregistrez-la depuis la liste des commandes</p>}
    </StudioSheet>
  );
};
