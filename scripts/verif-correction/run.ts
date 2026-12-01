// Test complet « Annuler / Modifier une commande payée » sur le restaurant FICTIF Krousty Sabaidi.
//   npm run verif:correction
// Ouvre une session de test, crée des commandes payées, les annule / corrige dans tous les cas
// (y compris deux caisses en même temps), vérifie la base et le Z, puis supprime tout ce qu'il a créé.
import { supabase } from './client';
import {
  paymentBreakdown, paymentFieldsFor, allocateRefund, cancelPaidOrder, correctPaidOrder,
  correctionErrorMessage, fetchOpenSession, type PayBreakdown,
} from '../../src/lib/paidOrderCorrection';

const RESTO = '7a8b1cf1-0f11-4c51-a902-fb7e6ab342fe'; // Krousty Sabaidi (fictif)
const OTHER = '2f03f68e-641a-4aa8-8887-95d84c9066cd';
const created: number[] = [];
let sessionId = '';
let fails = 0;
const ok = (cond: any, label: string, extra?: any) => {
  if (cond) console.log('  ok   ', label);
  else { fails++; console.log('  ÉCHEC', label, extra !== undefined ? JSON.stringify(extra) : ''); }
};
const expectError = async (p: Promise<any>, code: string, label: string) => {
  try { await p; ok(false, `${label} (aurait dû être refusé : ${code})`); }
  catch (e: any) { ok(String(e?.message || '').includes(code), `${label} → ${correctionErrorMessage(e)}`, e?.message); }
};
const line = (name: string, price: number, qty = 1) => ({ id: `t-${name}`, name, price, quantity: qty, total: price * qty, product: { id: `t-${name}`, name, price } });
const insertOrder = async (o: any) => {
  const { data, error } = await supabase.from('orders').insert([{
    restaurant_id: RESTO, session_id: sessionId, order_origin: 'caisse', is_paid: true, payment_status: 'paid',
    status: 'En cours', order_type_id: '633425b1-f86c-4c17-8cba-b258906ad317', customer_name: 'TEST CORRECTION', ...o,
  }]).select('*').single();
  if (error) throw error;
  created.push(data.id);
  return data;
};
const get = async (id: number) => (await supabase.from('orders').select('*').eq('id', id).single()).data;
const c = (v: any) => Math.round((Number(v) || 0) * 100);

// Z identique à CashSessionModal (ventes payées non annulées de la session)
const z = async () => {
  const { data } = await supabase.from('orders').select('total_price, payment_method, cash_amount, status, is_paid').eq('session_id', sessionId).eq('is_paid', true).neq('status', 'Annulée');
  return (data || []).reduce((t: PayBreakdown & { sales: number }, o: any) => {
    const b = paymentBreakdown(o);
    return { sales: t.sales + c(o.total_price), cash: t.cash + b.cash, card: t.card + b.card, tr: t.tr + b.tr };
  }, { sales: 0, cash: 0, card: 0, tr: 0 });
};
// Argent réellement encaissé / rendu pendant le test (ce que contiendraient tiroir et TPE)
const ledger = { cash: 0, card: 0, tr: 0 };
const move = (b: PayBreakdown, sign: 1 | -1) => { ledger.cash += sign * b.cash; ledger.card += sign * b.card; ledger.tr += sign * b.tr; };

// Correction comme la caisse : ce qui était payé ± l'écart
const correctLikeTill = async (order: any, newLines: any[], diffMethod: 'cash' | 'card' = 'cash', expected?: any) => {
  const paid = paymentBreakdown(order);
  const newCents = newLines.reduce((t, l) => t + c(l.total), 0);
  const delta = newCents - c(order.total_price);
  let next = { ...paid }; let refund: PayBreakdown | null = null;
  if (delta > 0) next = diffMethod === 'card' ? { ...paid, card: paid.card + delta } : { ...paid, cash: paid.cash + delta };
  else if (delta < 0) { refund = allocateRefund(paid, -delta); next = { cash: paid.cash - refund.cash, card: paid.card - refund.card, tr: paid.tr - refund.tr }; }
  const f = paymentFieldsFor(next);
  const res = await correctPaidOrder({
    orderId: order.id, restaurantId: RESTO,
    expectedDetails: expected?.details ?? order.order_details, expectedTotal: expected?.total ?? Number(order.total_price),
    next: { order_details: newLines, total_price: newCents / 100, payment_method: f.payment_method, cash_amount: f.cash_amount, order_type_id: order.order_type_id, delivery_fee: 0, comment: null, status: null, note: 'test' },
    staff: 'Test',
  });
  if (delta > 0) move(diffMethod === 'card' ? { cash: 0, card: delta, tr: 0 } : { cash: delta, card: 0, tr: 0 }, 1);
  if (refund) move(refund, -1);
  return { res, next, refund, f };
};

const main = async () => {
  console.log('Restaurant de test : Krousty Sabaidi');
  if (await fetchOpenSession(RESTO)) throw new Error('Une session est déjà ouverte sur Krousty Sabaidi : test arrêté');
  const { data: s, error: se } = await supabase.from('cash_sessions').insert([{ restaurant_id: RESTO, opening_float: 100, opening_cash_balance: 100, status: 'OPEN', opened_at: new Date().toISOString() }]).select('id').single();
  if (se) throw se;
  sessionId = s.id;
  ok(await fetchOpenSession(RESTO) === sessionId, 'session de test ouverte');

  // Ventes de départ
  const A = await insertOrder({ total_price: 12, payment_method: 'Espèces', cash_amount: 20, order_details: [line('Tacos', 12)] });
  const B = await insertOrder({ total_price: 9.8, payment_method: 'Carte bancaire', cash_amount: 0, order_details: [line('Bowl', 9.8)] });
  const C = await insertOrder({ total_price: 15, payment_method: 'Fractionné (CB: 10.00€ + Espèces: 5.00€)', cash_amount: 5, order_details: [line('Menu', 15)] });
  const D = await insertOrder({ total_price: 15, payment_method: 'Fractionné (CB: 10.00€ + Espèces: 5.00€)', cash_amount: 5, order_details: [line('Menu', 15)] });
  const E = await insertOrder({ total_price: 8, payment_method: 'Espèces', cash_amount: 8, discount_amount: 2, coupon_title: 'Employé', order_details: [line('Naan', 10)] });
  const F = await insertOrder({ total_price: 7, payment_method: 'en attente', is_paid: false, payment_status: 'pending', order_details: [line('Salade', 7)] });
  const G = await insertOrder({ total_price: 11, payment_method: 'Carte bancaire', order_details: [line('Riz', 11)] });
  const H = await insertOrder({ total_price: 6.5, payment_method: 'Titre restaurant', order_details: [line('Wrap', 6.5)] });
  [A, B, C, D, E, G, H].forEach(o => move(paymentBreakdown(o), 1));
  ok(/^C\d+$/.test(A.order_number), `numéros attribués (${A.order_number}…${H.order_number})`);

  console.log('\nAnnuler');
  await expectError(cancelPaidOrder({ orderId: A.id, restaurantId: RESTO, reason: '', staff: 'Test', refund: { cash: 1200, card: 0, tr: 0 } }), 'MOTIF_MANQUANT', 'motif vide');
  await expectError(cancelPaidOrder({ orderId: A.id, restaurantId: RESTO, reason: 'Erreur', staff: 'Test', refund: { cash: 1000, card: 0, tr: 0 } }), 'MONTANT_INVALIDE', 'remboursement ≠ montant payé');
  await expectError(cancelPaidOrder({ orderId: A.id, restaurantId: OTHER, reason: 'Erreur', staff: 'Test', refund: { cash: 1200, card: 0, tr: 0 } }), 'AUTRE_RESTAURANT', "restaurant d'une autre caisse");
  await expectError(cancelPaidOrder({ orderId: F.id, restaurantId: RESTO, reason: 'Erreur', staff: 'Test', refund: { cash: 700, card: 0, tr: 0 } }), 'NON_PAYEE', 'commande non payée');
  const refA = allocateRefund(paymentBreakdown(A), c(A.total_price));
  const rA = await cancelPaidOrder({ orderId: A.id, restaurantId: RESTO, reason: 'Erreur', staff: 'Test', refund: refA });
  move(refA, -1);
  const a2 = await get(A.id);
  ok(rA.ok && a2.status === 'Annulée' && a2.is_paid === false && a2.payment_status === 'refunded', 'espèces : commande annulée, non payée, remboursée');
  ok(Number(a2.refund_amount) === 12 && a2.refund_method === 'Espèces 12.00' && a2.cancel_reason === 'Erreur' && a2.cancelled_by === 'Test' && a2.cancelled_at, 'motif, montant, moyen, qui, quand', a2);
  await expectError(cancelPaidOrder({ orderId: A.id, restaurantId: RESTO, reason: 'Erreur', staff: 'Test', refund: refA }), 'DEJA_ANNULEE', 'deuxième annulation');

  // Deux caisses annulent la même commande au même moment : une seule passe
  const refG = allocateRefund(paymentBreakdown(G), c(G.total_price));
  const both = await Promise.allSettled([1, 2].map(() => cancelPaidOrder({ orderId: G.id, restaurantId: RESTO, reason: 'Client parti', staff: 'Test', refund: refG })));
  ok(both.filter(r => r.status === 'fulfilled').length === 1 && both.some(r => r.status === 'rejected' && String((r as any).reason?.message).includes('DEJA_ANNULEE')), 'deux caisses en même temps : une seule annulation');
  move(refG, -1);
  ok(refG.card === 1100 && refG.cash === 0, 'carte : remboursé sur le TPE');

  console.log('\nModifier');
  const before = await get(B.id);
  const r1 = await correctLikeTill(before, [line('Bowl', 9.8), line('Boisson', 2.5)], 'cash');
  const b2 = await get(B.id);
  const { data: corr1 } = await supabase.from('order_corrections').select('*').eq('order_id', B.id);
  const arch = (corr1 || [])[0];
  ok(c(b2.total_price) === 1230 && b2.payment_method === 'Fractionné (CB: 9.80€ + Espèces: 2.50€)' && Number(b2.cash_amount) === 2.5, '+2,50 € en espèces : nouvelle répartition', b2.payment_method);
  ok(b2.order_number === before.order_number && b2.corrected_at && b2.status === before.status && b2.is_paid, 'même numéro, statut cuisine gardé, toujours payée');
  ok((corr1 || []).length === 1 && c(arch.old_total) === 980 && c(arch.new_total) === 1230 && arch.old_payment_method === 'Carte bancaire'
     && JSON.stringify(arch.old_details) === JSON.stringify(before.order_details) && arch.old_order?.id === before.id && arch.staff_name === 'Test', 'original gardé dans les corrections', arch);
  const { count: dupCount } = await supabase.from('orders').select('id', { count: 'exact', head: true }).eq('session_id', sessionId).eq('order_number', before.order_number);
  ok(dupCount === 1, 'aucune 2e commande créée (pas de doublon cuisine / appli / livreurs)');
  const { error: directErr } = await supabase.from('order_corrections').insert([{ order_id: B.id, restaurant_id: RESTO, old_total: 0 }]);
  ok(!!directErr, 'corrections non modifiables directement');
  await expectError(correctLikeTill(b2, [line('Bowl', 9.8)], 'cash', { details: before.order_details, total: 9.8 }), 'MODIFIEE_AILLEURS', 'version périmée (modifiée ailleurs)');

  const after = await insertOrder({ total_price: 5, payment_method: 'Espèces', order_details: [line('Eau', 5)] });
  move(paymentBreakdown(after), 1);
  const num = (n: string) => Number(String(n).slice(1));
  ok(num(after.order_number) === num(H.order_number) + 1, `aucun numéro sauté (${H.order_number} → ${after.order_number})`);

  const r2 = await correctLikeTill(C, [line('Menu', 13)]);
  const c2 = await get(C.id);
  ok(r2.refund?.cash === 200 && r2.refund?.card === 0 && c2.payment_method === 'Fractionné (CB: 10.00€ + Espèces: 3.00€)', '-2 € : rendu en espèces d’abord', c2.payment_method);
  const r3 = await correctLikeTill(D, [line('Menu', 4)]);
  const d2 = await get(D.id);
  ok(r3.refund?.cash === 500 && r3.refund?.card === 600 && d2.payment_method === 'Carte bancaire' && c(d2.total_price) === 400, '-11 € : 5 € espèces + 6 € sur le TPE', r3.refund);
  await expectError(correctLikeTill(E, [line('Naan', 10)]), 'REMISE', 'commande avec remise');
  await expectError(correctLikeTill(after, []), 'PANIER_VIDE', 'ticket vide');
  await expectError(correctLikeTill(F, [line('Salade', 9)]), 'NON_PAYEE', 'commande non payée');

  // Deux caisses corrigent la même commande au même moment : une seule passe
  const hNow = await get(H.id);
  const par = await Promise.allSettled([
    correctLikeTill(hNow, [line('Wrap', 6.5), line('Cookie', 2)], 'card'),
    correctLikeTill(hNow, [line('Wrap', 6.5), line('Cookie', 2)], 'card'),
  ]);
  ok(par.filter(r => r.status === 'fulfilled').length === 1 && par.some(r => r.status === 'rejected' && String((r as any).reason?.message).includes('MODIFIEE_AILLEURS')), 'deux caisses en même temps : une seule correction');
  const h2 = await get(H.id);
  ok(h2.payment_method === 'Fractionné (CB: 2.00€ + TR: 6.50€)' && c(h2.total_price) === 850, 'titre resto + CB', h2.payment_method);
  const { data: corrH } = await supabase.from('order_corrections').select('id').eq('order_id', H.id);
  ok((corrH || []).length === 1, 'une seule correction enregistrée pour la gagnante');

  console.log('\nZ et historique');
  const zz = await z();
  ok(zz.cash === ledger.cash && zz.card === ledger.card && zz.tr === ledger.tr, `Z = argent réel (espèces ${zz.cash / 100} €, CB ${zz.card / 100} €, TR ${zz.tr / 100} €)`, { zz, ledger });
  ok(zz.sales === zz.cash + zz.card + zz.tr, `chiffre d'affaires ${zz.sales / 100} €`);
  const { data: hist } = await supabase.from('orders').select('id').eq('session_id', sessionId).or('is_paid.eq.true,status.eq.Annulée');
  ok((hist || []).length === 8, `historique : ventes + annulées, sans doublon (${(hist || []).length})`);

  console.log('\nAprès le Z');
  await supabase.from('cash_sessions').update({ status: 'CLOSED', closed_at: new Date().toISOString() }).eq('id', sessionId);
  await expectError(cancelPaidOrder({ orderId: after.id, restaurantId: RESTO, reason: 'Erreur', staff: 'Test', refund: { cash: 500, card: 0, tr: 0 } }), 'SESSION_CLOSE', 'annulation refusée');
  await expectError(correctLikeTill(after, [line('Eau', 6)]), 'SESSION_CLOSE', 'correction refusée');
};

main()
  .catch(e => { fails++; console.error('ERREUR', e?.message || e); })
  .finally(async () => {
    if (created.length) await supabase.from('orders').delete().in('id', [...new Set(created)]);
    if (sessionId) await supabase.from('cash_sessions').delete().eq('id', sessionId);
    const { count } = await supabase.from('orders').select('id', { count: 'exact', head: true }).eq('customer_name', 'TEST CORRECTION').eq('restaurant_id', RESTO);
    console.log(`\nNettoyage : ${count ?? '?'} commande de test restante`);
    console.log(fails ? `\n${fails} ÉCHEC(S)` : '\nTout est bon');
    process.exit(fails ? 1 : 0);
  });
