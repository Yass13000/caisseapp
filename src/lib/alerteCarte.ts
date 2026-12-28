// Commande « à régler » dont la carte a été, ou a peut-être été, débitée sur la borne.
// La borne l'écrit dans la note de la commande (Project1, src/lib/offlineOrderQueue.ts) : textes lus ici,
// contrôlés par npm run verif:terminal.
export interface AlerteCarte {
  /** payee : débit certain. verifier : le terminal n'a pas répondu, le comptoir tranche */
  type: 'payee' | 'verifier';
  centimes: number;
  /** payee : code du paiement. verifier : référence que le client a lue sur la borne */
  ref: string;
}

const NOTES: [AlerteCarte['type'], RegExp][] = [
  ['payee', /DÉJÀ PAYÉE PAR CARTE : ([\d.,]+) €[^\]]*? — ([^\]\s]+)\]/],
  ['verifier', /CARTE À VÉRIFIER : ([\d.,]+) €[^\]]*? — réf\. ([^\]\s]+)\]/],
];

export const alerteCarte = (note: unknown): AlerteCarte | null => {
  for (const [type, forme] of NOTES) {
    const lu = forme.exec(String(note || ''));
    if (lu) return { type, centimes: Math.round(parseFloat(lu[1].replace(',', '.')) * 100), ref: lu[2] };
  }
  return null;
};
