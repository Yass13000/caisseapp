// Règles communes : ne jamais écraser une commande payée ou annulée entre-temps.

import { ORDER_TYPE_ID } from '@/lib/orderTypes';

export interface OrderState {
  is_paid?: boolean | null;
  payment_status?: string | null;
  status?: string | null;
  payment_method?: string | null;
  total_price?: number | string | null;
  cash_amount?: number | string | null;
  session_id?: string | number | null;
  sumup_transaction_id?: string | null;
}
/** Colonnes à lire pour ces contrôles */
export const ORDER_STATE_COLUMNS = 'id, order_number, is_paid, payment_status, status, payment_method, total_price, cash_amount, session_id, sumup_transaction_id';

export const isPaidState = (o: OrderState) => o.is_paid === true || o.payment_status === 'paid';
export const isCancelledState = (o: OrderState) => o.status === 'Annulée';

const cents = (v: unknown) => Math.round((Number(v) || 0) * 100);

/** La commande payée en base l'est-elle par CE paiement (réponse perdue en route) ? */
export const isSamePayment = (current: OrderState, mine: OrderState): boolean => {
  if (!isPaidState(current)) return false;
  // Deux paiements au TPE : seul le code fait foi
  if (mine.sumup_transaction_id || current.sumup_transaction_id) return current.sumup_transaction_id === mine.sumup_transaction_id;
  return cents(current.total_price) === cents(mine.total_price)
    && String(current.payment_method || '') === String(mine.payment_method || '')
    && cents(current.cash_amount) === cents(mine.cash_amount)
    && String(current.session_id ?? '') === String(mine.session_id ?? '');
};

export type SyncDecision =
  | { action: 'update' }
  | { action: 'done' }                       // déjà enregistrée par ce même ticket
  | { action: 'conflict'; reason: string };  // ne rien écraser, prévenir la caisse

/** Ticket hors ligne d'une commande rouverte : que faire au retour d'Internet ? */
export const decideOfflineUpdate = (current: OrderState | null, ticket: OrderState): SyncDecision => {
  if (!current) return { action: 'conflict', reason: 'commande introuvable' };
  const ticketPaid = ticket.is_paid === true;
  if (ticketPaid && isSamePayment(current, ticket)) return { action: 'done' };
  if (isCancelledState(current)) return { action: 'conflict', reason: 'annulée entre-temps' };
  if (isPaidState(current)) return { action: 'conflict', reason: ticketPaid ? 'déjà encaissée sur un autre poste' : 'encaissée entre-temps' };
  return { action: 'update' };
};

// Même contenu quel que soit l'ordre des clés (la base les range à sa façon)
const contenu = (v: any): string => {
  if (Array.isArray(v)) return `[${v.map(contenu).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${k}:${contenu(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};
/** Ticket en attente dont la réponse s'est perdue : la base a-t-elle déjà tout ? (l'état et la session vivent leur vie) */
export const dejaEnregistree = (current: any, ticket: any): boolean =>
  !!current && !isPaidState(current) && !isCancelledState(current)
  && Object.keys(ticket).every(k => ['status', 'session_id', 'magasin'].includes(k) || ticket[k] === undefined || contenu(current[k]) === contenu(ticket[k]));

/** Alerte « points non débités » écrite dans le commentaire d'une vente gardée en local */
export const alertePointsNonDebites = (comment: unknown): string | null =>
  /\[⚠️ POINTS FIDÉLITÉ NON DÉBITÉS[^\]]*\]/.exec(String(comment || ''))?.[0] ?? null;

// ── Tickets écartés par la synchro : gardés sur la caisse, jamais perdus ──
const CONFLICTS = 'pos_sync_conflicts';
export const keepSyncConflict = (ticket: any, reason: string): boolean => {
  try {
    const list = JSON.parse(localStorage.getItem(CONFLICTS) || '[]');
    list.push({ at: new Date().toISOString(), reason, ticket });
    localStorage.setItem(CONFLICTS, JSON.stringify(list));
    return true;
  } catch { return false; }
};
export interface SyncConflict { at: string; reason: string; ticket: any }
export const listSyncConflicts = (): SyncConflict[] => {
  try { const l = JSON.parse(localStorage.getItem(CONFLICTS) || '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
};
/** Ticket vérifié par le gérant : retiré de la liste */
export const dropSyncConflict = (at: string): SyncConflict[] => {
  const rest = listSyncConflicts().filter(c => c.at !== at);
  try { localStorage.setItem(CONFLICTS, JSON.stringify(rest)); } catch { /* reste affiché la prochaine fois */ }
  return rest;
};

/**
 * Début de la liste « à encaisser » d'aujourd'hui : minuit, ou l'ouverture de la caisse si elle
 * date de la veille (service qui passe minuit), sans jamais remonter à plus de 24 h.
 */
export const pendingSince = (sessionOpenedAt?: string | null, now: Date = new Date()): string => {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
  const opened = sessionOpenedAt ? new Date(sessionOpenedAt).getTime() : NaN;
  const start = Number.isFinite(opened) ? Math.min(midnight, opened) : midnight;
  return new Date(Math.max(start, now.getTime() - 24 * 60 * 60 * 1000)).toISOString();
};

/** Heure prévue d'une commande (sans fuseau = enregistrée en UTC), sinon null */
export const scheduledMs = (raw?: string | null): number | null => {
  const s = String(raw || '').trim().replace(' ', 'T');
  if (!s) return null;
  const t = new Date(/[zZ]$|[+-]\d{2}(:?\d{2})?$/.test(s) ? s : `${s}Z`).getTime();
  return Number.isFinite(t) ? t : null;
};

/**
 * Stand : commandes de l'autre restaurant proposées aussi à cette caisse (borne et appli, à régler au comptoir).
 * Celle qui encaisse prend la vente. Les livraisons restent à la caisse de l'hôte, qui règle ses livreurs.
 */
export const aReglerAuStand = <T extends { in: (c: string, v: string[]) => any; or: (f: string) => any }>(requete: T): T =>
  requete.in('order_origin', ['borne', 'app']).or(`order_type_id.is.null,order_type_id.neq.${ORDER_TYPE_ID.LIVRAISON}`);
