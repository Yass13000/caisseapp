// Carte déjà acceptée par le TPE mais vente pas encore enregistrée : gardé jusqu'à l'enregistrement,
// pour ne JAMAIS débiter une deuxième fois (refus de la base, coupure, fermeture de la caisse…).
export interface CardCharge {
  /** Part carte débitée, en centimes */
  cents: number;
  /** Total de la vente au moment du débit, en centimes (remise déduite) */
  totalCents: number;
  method: string;
  cashAmount: number;
  discount?: { amount: number; label: string; reason: string; reprise?: boolean } | null;
  /** Code SumUp (absent si validé à la main) */
  code: string | null;
  at: number;
}

const STORE = 'pos_card_charges';
export const CART_KEY = 'cart';
export const chargeKey = (orderId: string | number | null | undefined) => (orderId != null && orderId !== '' ? `order:${orderId}` : CART_KEY);

let memory: Record<string, CardCharge> | null = null;
const all = (): Record<string, CardCharge> => {
  if (!memory) {
    try { memory = JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch { memory = {}; }
  }
  return memory!;
};
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(all())); } catch { /* reste en mémoire */ } };

export const getCharge = (key: string): CardCharge | null => all()[key] || null;
export const setCharge = (key: string, charge: CardCharge) => { all()[key] = charge; save(); };
export const clearCharge = (key: string) => { if (all()[key]) { delete all()[key]; save(); } };

const eur = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
export const chargeLabel = (c: CardCharge) => `${eur(c.cents)}${c.code ? ` (SumUp ${c.code})` : ''}`;

/**
 * Un paiement carte attend déjà pour cette vente : que faire ?
 *  'use'  : enregistrer la vente avec ce paiement, sans débiter
 *  'free' : paiement remboursé, confirmé par la caissière : on repart de zéro
 *  'stop' : ne rien faire
 * Montant différent : jamais réutilisé.
 */
export const resolvePendingCharge = (
  key: string,
  totalCents: number,
  ask: (msg: string) => boolean
): 'none' | 'use' | 'free' | 'stop' => {
  const c = getCharge(key);
  if (!c) return 'none';
  if (c.totalCents === totalCents) {
    if (ask(`Carte déjà débitée : ${chargeLabel(c)}\nLa vente n'a pas été enregistrée.\n\nOK : l'enregistrer avec ce paiement, sans débiter.`)) return 'use';
  }
  if (ask(`Carte déjà débitée : ${chargeLabel(c)}\n${c.totalCents === totalCents ? '' : `Le total a changé (${eur(c.totalCents)} au moment du paiement).\n`}\nOK : ce paiement a été REMBOURSÉ sur SumUp, encaisser à nouveau.\nAnnuler : ne rien faire.`)) {
    clearCharge(key);
    return 'free';
  }
  return 'stop';
};
