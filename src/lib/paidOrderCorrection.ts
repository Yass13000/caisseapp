// Annuler ou modifier une commande DÉJÀ PAYÉE.
//
// Règle : une vente encaissée n'est jamais effacée. L'annulation la passe « Annulée »
// (remboursée) ; la modification garde l'original dans « order_corrections » puis enregistre le nouveau contenu,
// et seul l'écart d'argent bouge. Tout est fait par deux fonctions de la base
// (docs/commandes-payees-correction.sql) qui revérifient chaque règle dans une transaction.
//
// La répartition espèces / CB / titres-restaurant suit EXACTEMENT le calcul du Z
// (CashSessionModal) : ce qui est rendu ou encaissé ici retombe juste au comptage du tiroir.

import { magasinDeCaisse } from '@/lib/magasin';
import { supabase } from '@/lib/supabaseClient';

export interface PayBreakdown { cash: number; card: number; tr: number } // en centimes

const cents = (v: any) => Math.round((Number(v) || 0) * 100);
const norm = (s: any) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Répartition d'une commande payée entre espèces, CB et titres-restaurant (même logique que le Z). */
export const paymentBreakdown = (order: any): PayBreakdown => {
  const amount = Math.max(0, cents(order?.total_price));
  const method = norm(order?.payment_method);
  if (method.includes('fractionn') || method.includes('mixte')) {
    const cash = Math.min(amount, Math.max(0, cents(order?.cash_amount)));
    const trMatch = method.match(/\btr:\s*([0-9]+(?:[.,][0-9]+)?)/);
    const tr = Math.min(Math.max(0, amount - cash), trMatch ? cents(trMatch[1].replace(',', '.')) : 0);
    return { cash, tr, card: Math.max(0, amount - cash - tr) };
  }
  if (method.includes('carte') || method.includes('cb') || method.includes('card') || method.includes('sumup')) return { cash: 0, card: amount, tr: 0 };
  if (method === 'counter' || method.includes('espece') || method.includes('cash')) return { cash: amount, card: 0, tr: 0 };
  if (method.includes('titre') || method.includes('ticket') || method.includes('resto')) return { cash: 0, card: 0, tr: amount };
  return { cash: amount, card: 0, tr: 0 };
};

/** Libellé + part espèces à enregistrer pour une répartition (même format que l'encaissement). */
export const paymentFieldsFor = (b: PayBreakdown): { payment_method: string; cash_amount: number } => {
  const parts = ([['CB', b.card], ['Espèces', b.cash], ['TR', b.tr]] as [string, number][]).filter(([, c]) => c > 0);
  const cash = b.cash / 100;
  if (parts.length === 0) return { payment_method: 'Espèces', cash_amount: 0 };
  if (parts.length === 1) {
    const [m] = parts[0];
    return { payment_method: m === 'CB' ? 'Carte bancaire' : m === 'TR' ? 'Titre restaurant' : 'Espèces', cash_amount: cash };
  }
  const split = (short: boolean) =>
    `Fractionné (${parts.map(([m, c]) => `${short && m === 'Espèces' ? 'ESP' : m}: ${(c / 100).toFixed(2)}${short ? '' : '€'}`).join(' + ')})`;
  return { payment_method: split(false).length <= 50 ? split(false) : split(true), cash_amount: cash };
};

/** Somme à rendre répartie comme elle a été payée : espèces d'abord, puis CB, puis titres. */
export const allocateRefund = (paid: PayBreakdown, refundCents: number): PayBreakdown => {
  let left = Math.max(0, refundCents);
  const cash = Math.min(left, paid.cash); left -= cash;
  const card = Math.min(left, paid.card); left -= card;
  const tr = Math.min(left, paid.tr); left -= tr;
  return { cash: cash + left, card, tr }; // « left » ne peut rester > 0 que si les données sont incohérentes
};

export const totalOf = (b: PayBreakdown) => b.cash + b.card + b.tr;

export const euros = (c: number) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

export const isCancelled = (o: any) => norm(o?.status).startsWith('annul');
const isOffered = (o: any) => norm(o?.payment_method).startsWith('offert');

/** Commande déjà sortie de la cuisine : pas de ticket « annulée » à imprimer. */
export const isKitchenDone = (o: any) => /pr[eê]t|termin|r[ée]cup|livr|servi/i.test(String(o?.status || ''));

export type PaidOrderBlock = null | string;

/**
 * Pourquoi cette commande ne peut pas être annulée (null = possible).
 * `openSessionId` : session de caisse ouverte en ce moment.
 */
export const cancelBlockReason = (o: any, openSessionId: string | null | undefined): PaidOrderBlock => {
  if (!o || isCancelled(o)) return 'Déjà annulée';
  if (!o.is_paid) return 'Non payée';
  if (!openSessionId || String(o.session_id || '') !== String(openSessionId)) return 'Journée clôturée';
  return null;
};

export const correctBlockReason = (o: any, openSessionId: string | null | undefined): PaidOrderBlock => {
  const base = cancelBlockReason(o, openSessionId);
  if (base) return base;
  if (isOffered(o) || Number(o.discount_amount) > 0) return 'Remise appliquée';
  return null;
};

const MESSAGES: Record<string, string> = {
  INTROUVABLE: 'Commande introuvable',
  AUTRE_RESTAURANT: "Commande d'un autre restaurant",
  DEJA_ANNULEE: 'Commande déjà annulée',
  NON_PAYEE: "Commande non payée : l'annuler depuis le suivi",
  SESSION_CLOSE: 'Journée clôturée : commande non modifiable',
  MOTIF_MANQUANT: 'Choisissez un motif',
  MONTANT_INVALIDE: 'Montant incohérent',
  REMISE: 'Commande avec remise : seulement annulable',
  MODIFIEE_AILLEURS: 'Commande modifiée sur un autre poste : rechargez-la',
  PANIER_VIDE: 'Ticket vide : utilisez Annuler',
};

/** Message lisible pour une erreur des fonctions de la base. */
export const correctionErrorMessage = (err: any): string => {
  const raw = String(err?.message || err || '');
  const code = Object.keys(MESSAGES).find(k => raw.includes(k));
  if (code) return MESSAGES[code];
  if (/could not find the function|does not exist|PGRST202/i.test(raw) || err?.code === 'PGRST202') {
    return 'Fonction absente : lancer docs/commandes-payees-correction.sql dans Supabase';
  }
  if (/fetch|network|Failed to/i.test(raw)) return 'Connexion impossible : réessayez';
  return raw || 'Erreur inconnue';
};

export const cancelPaidOrder = async (args: {
  orderId: string | number; restaurantId: string; reason: string; staff: string | null; refund: PayBreakdown;
}) => {
  const { data, error } = await supabase.rpc('pos_cancel_paid_order', {
    p_order_id: Number(args.orderId),
    p_restaurant_id: args.restaurantId,
    p_reason: args.reason,
    p_staff: args.staff || '',
    p_refund_cash: args.refund.cash / 100,
    p_refund_card: args.refund.card / 100,
    p_refund_other: args.refund.tr / 100,
  });
  if (error) throw error;
  return data as { ok: boolean; order_number: string; refund: number; refund_method: string | null; status: string };
};

export const correctPaidOrder = async (args: {
  orderId: string | number; restaurantId: string;
  expectedDetails: any; expectedTotal: number;
  next: {
    order_details: any[]; total_price: number; payment_method: string; cash_amount: number;
    order_type_id?: string | null; delivery_fee?: number; comment?: string | null; status?: string | null; note?: string;
  };
  staff: string | null;
}) => {
  const { data, error } = await supabase.rpc('pos_correct_paid_order', {
    p_order_id: Number(args.orderId),
    p_restaurant_id: args.restaurantId,
    p_expected_details: args.expectedDetails,
    p_expected_total: args.expectedTotal,
    p_new: args.next,
    p_staff: args.staff || '',
  });
  if (error) throw error;
  return data as { ok: boolean; order_number: string; correction_id: number; old_total: number; new_total: number };
};

/** Corrections enregistrées pour ces commandes (état d'origine, écart), par commande. */
export const fetchCorrections = async (orderIds: (string | number)[]): Promise<Map<string, any[]>> => {
  const map = new Map<string, any[]>();
  if (orderIds.length === 0) return map;
  const { data, error } = await supabase
    .from('order_corrections')
    .select('id, order_id, created_at, staff_name, old_total, new_total, note')
    .in('order_id', orderIds.map(Number))
    .order('created_at', { ascending: true });
  if (error) return map;
  (data || []).forEach((c: any) => {
    const k = String(c.order_id);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(c);
  });
  return map;
};

/** Session de caisse ouverte du restaurant (null = aucune, undefined = base injoignable). */
export const fetchOpenSession = async (restaurantId: string | null): Promise<string | null | undefined> => {
  if (!restaurantId) return null;
  const { data, error } = await supabase
    .from('cash_sessions').select('id')
    .eq('restaurant_id', restaurantId).eq('magasin', magasinDeCaisse(restaurantId)).eq('status', 'OPEN').is('closed_at', null)
    .order('opened_at', { ascending: false }).limit(1).maybeSingle();
  if (error) return undefined;
  return data?.id ?? null;
};
