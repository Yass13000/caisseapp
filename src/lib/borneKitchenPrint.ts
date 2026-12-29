// Tickets cuisine des commandes PAYÉES À LA BORNE, imprimés par la caisse.
//
// Une commande payée à la borne n'est jamais encaissée ici : son ticket cuisine ne sortait
// que si la borne avait sa propre imprimante. La base marque ces commandes « à imprimer »
// (docs/tickets-cuisine-borne.sql) ; chaque caisse allumée écoute les nouvelles commandes,
// RÉSERVE la commande (une seule caisse y arrive, même avec plusieurs caisses) puis l'imprime.
// Impression ratée (imprimante éteinte…) : la réservation est rendue et la caisse réessaie.
//
// Commandes passées sur l'APPLI CLIENT : même chemin, payées ou non (espèces au comptoir).
// À leur arrivée, une seule caisse les réserve et imprime le ticket cuisine ET le ticket caisse,
// avec « COMMANDE APP » en gros en haut. Rien à régler dans la base pour celles-ci.

import { useEffect } from 'react';
import { toast } from 'sonner';
import { IMPRIMANTE_REVENUE } from '@/lib/etatImprimantes';
import { supabase } from '@/lib/supabaseClient';
import { onSignal, sendSignal } from '@/lib/signals';
import { subscribeOrders, ordersLiveConnected } from '@/lib/ordersLive';
import { buildKitchenReceiptPayload, buildReceiptPayloadFromOrder, fetchOptionGroupMapping, kitchenCustomerName, flattenTicketComment, isAppOrder, isOrderPaid, plannedForLabel } from '@/lib/orderFormatter';
import { extractOrderItems } from '@/lib/loadedOrderPricing';
import { ORDER_TYPE_ID } from '@/lib/orderTypes';

/** Réglage propre à chaque caisse (gardé dans le navigateur de la caisse) */
export const BORNE_KITCHEN_KEY = 'print_borne_kitchen';
export const isBorneKitchenPrintEnabled = () => {
  try { return localStorage.getItem(BORNE_KITCHEN_KEY) !== 'false'; } catch { return true; }
};
export const setBorneKitchenPrintEnabled = (on: boolean) => {
  try { localStorage.setItem(BORNE_KITCHEN_KEY, String(on)); } catch { /* sans effet */ }
  window.dispatchEvent(new Event('borne_kitchen_setting_changed'));
};

const WINDOW_MINUTES = 30;   // commandes plus anciennes : jamais imprimées en rattrapage
// Filet de sécurité si une notification en direct est perdue (le direct reste le chemin normal).
// 60 s et non 20 s : ces relectures de chaque caisse pesaient lourd sur la base pendant le service.
const POLL_MS = 60000;
// Direct en bonne santé et aucune impression à réessayer : la relecture de secours n'a lieu
// que toutes les 5 minutes (chaque nouvelle commande arrive déjà par le direct)
const LIVE_SWEEP_MS = 5 * 60000;
const MAX_ATTEMPTS = 3;
const PAUSE_MS = 120000;     // après 3 échecs : nouvel essai 2 minutes plus tard (imprimante rallumée)
const KITCHEN_OFF_WAIT_MS = 30000; // caisse au bon cuisine coupé : laisse d'abord sa chance à une caisse qui l'imprime

// Relecture de contrôle : seulement les colonnes utiles pour savoir si la commande attend son ticket.
// La commande complète est relue au moment de la réserver (une seule fois, par une seule caisse).
const SWEEP_COLUMNS = 'id, restaurant_id, order_origin, status, created_at, scheduled_time, kitchen_printed_at, kitchen_print_requested_at';

const getSetting = (key: string, fallback: any) => {
  const api = (window as any).electronAPI;
  if (api?.getSetting) return api.getSetting(key, fallback);
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
};

// Imprimantes qui ne sortent pas de papier (le ticket finirait en fichier)
const VIRTUAL_PRINTER = /pdf|xps|onenote|fax|document writer|send to/i;
let printerCheck: { at: number; ok: boolean } | null = null;

/**
 * Cette caisse a-t-elle une vraie imprimante ? Une caisse sans imprimante (juste pour le tableau)
 * ne doit pas prendre les commandes : sur Windows, elle « imprimait » sur l'imprimante par défaut
 * (souvent un PDF) et la commande passait pour imprimée sans qu'aucun ticket ne sorte.
 * Imprimante choisie dans les réglages : oui. Sinon, sur Windows, on regarde les imprimantes
 * installées (hors PDF, XPS…), une fois par minute. Tablette Android : inchangé.
 */
const hasRealPrinter = async (): Promise<boolean> => {
  if (getSetting('imprimante_cuisine', '') || getSetting('imprimante_caisse', '')) return true;
  const api = (window as any).electronAPI;
  if (!/Electron/i.test(navigator.userAgent) || typeof api?.getPrinters !== 'function') return true;
  if (printerCheck && Date.now() - printerCheck.at < 60000) return printerCheck.ok;
  let ok = true;
  try {
    const list = await api.getPrinters();
    if (Array.isArray(list)) ok = list.some((p: any) => p?.name && !VIRTUAL_PRINTER.test(String(p.name)));
  } catch { /* dans le doute : comme avant */ }
  printerCheck = { at: Date.now(), ok };
  return ok;
};

const typeLabel = (id: string) =>
  id === ORDER_TYPE_ID.EMPORTER ? 'EMPORTER' : id === ORDER_TYPE_ID.LIVRAISON ? 'LIVRAISON' : 'SUR PLACE';

// Rattrapage des commandes appli : seulement les 30 dernières minutes
const appWindowStart = () => Date.now() - WINDOW_MINUTES * 60000;

const isBornePending = (o: any) => o && o.kitchen_print_requested_at && !o.kitchen_printed_at && o.status !== 'Annulée';
// « fresh » : commande annoncée en direct à sa création. Son heure vient du téléphone du client
// (parfois mal réglé) : on ne la contrôle que pour le rattrapage, jamais pour une arrivée en direct.
// Précommande (passée plus tôt pour plus tard, ex. à 11 h pour 20 h 30) : rattrapée tant que son
// heure prévue n'est pas passée, même si la caisse était éteinte quand elle est arrivée
const isUpcomingPreorder = (o: any) =>
  Date.parse(o?.scheduled_time || '') >= appWindowStart()
  && Date.parse(o?.created_at || '') >= Date.now() - 24 * 3600000;
const isAppPending = (o: any, fresh = false) =>
  o && isAppOrder(o) && !o.kitchen_printed_at && o.status !== 'Annulée'
  && (fresh || Date.parse(o.created_at || '') >= appWindowStart() || isUpcomingPreorder(o));
const isPending = (o: any, fresh = false) => isBornePending(o) || isAppPending(o, fresh);

/**
 * À l'encaissement : réserve l'impression des tickets de la commande, en une seule opération
 * (la même que l'impression automatique à l'arrivée, donc jamais les deux à la fois).
 *  'mine'  : personne ne les avait imprimés → à imprimer maintenant
 *  'taken' : déjà sortis (ou en cours d'impression par une autre caisse) → ne rien réimprimer
 *  'error' : réseau indisponible → on imprime, comme avant
 */
export const claimTickets = async (orderId: any): Promise<'mine' | 'taken' | 'error'> => {
  if (orderId === null || orderId === undefined || orderId === '') return 'error';
  try {
    const { data, error } = await supabase
      .from('orders')
      .update({ kitchen_printed_at: new Date().toISOString() })
      .eq('id', orderId)
      .is('kitchen_printed_at', null)
      .select('id');
    if (error) return 'error';
    return data && data.length > 0 ? 'mine' : 'taken';
  } catch {
    return 'error';
  }
};

/** Ticket cuisine complet imprimé à l'encaissement : noté sur la commande, la caisse ne le réimprimera pas */
export const markKitchenPrinted = (orderId: any) => {
  if (orderId === null || orderId === undefined || orderId === '') return;
  supabase.from('orders').update({ kitchen_printed_at: new Date().toISOString() })
    .eq('id', orderId).is('kitchen_printed_at', null)
    .then(() => {}, () => {});
};

/** Ticket cuisine déjà sorti (borne ou appli) : à l'encaissement on n'en réimprime pas un complet */
export const kitchenAlreadyPrinted = async (orderId: any): Promise<boolean> => {
  if (orderId === null || orderId === undefined || orderId === '') return false;
  try {
    const { data } = await supabase.from('orders').select('kitchen_printed_at').eq('id', orderId).maybeSingle();
    return !!data?.kitchen_printed_at;
  } catch {
    return false; // dans le doute on imprime, comme avant
  }
};

// Bon réparti sur plusieurs imprimantes dont une en panne : celles déjà servies, par commande, ne réimpriment pas
const dejaServies = new Map<string, string[]>();
const imprimerCuisine = async (api: any, order: any, payload: any): Promise<boolean> => {
  const cle = String(order?.id ?? '');
  const servies = dejaServies.get(cle);
  const res = await api.printReceipt(servies?.length ? { ...payload, skipGroups: servies } : payload, getSetting('imprimante_cuisine', undefined) || undefined);
  if (res?.success) dejaServies.delete(cle);
  else if (res?.printedGroups?.length) {
    dejaServies.set(cle, res.printedGroups.map(String));
    if (dejaServies.size > 200) dejaServies.delete(dejaServies.keys().next().value as string);
  }
  return !!res?.success;
};

/** Imprime le ticket cuisine d'une commande borne ; true si l'imprimante l'a accepté. */
export const printBorneKitchenTicket = async (order: any, restaurantId: string): Promise<boolean> => {
  const api = (window as any).electronAPI;
  if (!api?.printReceipt) return false;
  const items = extractOrderItems(order.order_details);
  if (items.length === 0) return true; // rien à préparer
  let mapping: Record<string, string> = {};
  try { mapping = await fetchOptionGroupMapping(items, restaurantId); } catch { /* noms d'options seulement */ }
  const payload = buildKitchenReceiptPayload({
    orderNumber: order.order_number || String(order.id).slice(0, 4),
    orderType: typeLabel(order.order_type_id),
    items,
    groupMapping: mapping,
    orderDate: new Date(order.created_at || Date.now()).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    comment: order.comment || '',
    customer_name: kitchenCustomerName(order.customer_name),
  });
  payload.comment = flattenTicketComment(order.comment || '');
  try {
    return await imprimerCuisine(api, order, payload);
  } catch {
    return false;
  }
};

/** Commande appli : ticket cuisine puis ticket caisse, « COMMANDE APP » en tête. true si la cuisine est servie. */
export const printAppOrderTickets = async (order: any, restaurantId: string): Promise<boolean> => {
  const api = (window as any).electronAPI;
  if (!api?.printReceipt) return false;
  const items = extractOrderItems(order.order_details);
  let mapping: Record<string, string> = {};
  try { mapping = await fetchOptionGroupMapping(items, restaurantId); } catch { /* noms d'options seulement */ }
  const forTime = plannedForLabel(order);

  // 1. Cuisine (rien si les réglages de la caisse l'ont coupée ou s'il n'y a rien à préparer)
  if (getSetting('print_kitchen_ticket', 'true') !== 'false' && items.length > 0 && order.status !== 'Prêt') {
    const payload = buildKitchenReceiptPayload({
      orderNumber: order.order_number || String(order.id).slice(0, 4),
      orderType: typeLabel(order.order_type_id),
      items,
      groupMapping: mapping,
      orderDate: new Date(order.created_at || Date.now()).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
      comment: order.comment || '',
      customer_name: kitchenCustomerName(order.customer_name),
      banner: 'COMMANDE APP',
      bannerSub: forTime,
    });
    payload.comment = flattenTicketComment(order.comment || '');
    try {
      if (!(await imprimerCuisine(api, order, payload))) return false;
    } catch {
      return false;
    }
  }

  // 2. Caisse : ticket client (un échec ici ne réimprime pas la cuisine)
  if (getSetting('auto_print_receipt', 'true') !== 'false') {
    try {
      const receipt: any = await buildReceiptPayloadFromOrder(order, mapping);
      if (receipt) {
        receipt.comment = flattenTicketComment(order.comment || order.notes || '');
        receipt.customer_address_complement = order.customer_address_complement || '';
        receipt.customer_address = order.customer_address || '';
        receipt.customer_name = order.customer_name || '';
        receipt.customer_phone = order.customer_phone || '';
        receipt.topBanner = 'COMMANDE APP';
        receipt.topBannerSub = [isOrderPaid(order) ? 'DÉJÀ PAYÉE' : 'À ENCAISSER', forTime].filter(Boolean).join('\n');
        const res = await api.printReceipt(receipt, getSetting('imprimante_caisse', undefined) || undefined);
        if (!res?.success) toast.error(`Ticket caisse de la commande app ${order.order_number || ''} non imprimé : réimprimez-le depuis le suivi`, { duration: 15000, position: 'bottom-left' });
      }
    } catch { /* la cuisine est servie : pas de nouvel essai */ }
  }
  return true;
};

/**
 * Écoute les commandes borne payées et imprime leur ticket cuisine.
 * Caisse Windows (exe) ou Android (APK) : les deux fournissent window.electronAPI.printReceipt.
 * Ce pont est vérifié à chaque passage, pas seulement à l'ouverture : sur certaines tablettes
 * Android il n'est prêt que quelques secondes après le démarrage.
 */
export const useBorneKitchenPrinting = (restaurantId: string | null, active: boolean) => {
  useEffect(() => {
    if (!active || !restaurantId) return;
    const canPrint = () => !!(window as any).electronAPI?.printReceipt;
    let stopped = false;
    const busy = new Set<string>();
    const attempts = new Map<string, { n: number; at: number }>();
    const firstSeen = new Map<string, number>();

    const handle = async (order: any, fresh = false) => {
      const key = String(order?.id ?? '');
      if (!key || stopped || busy.has(key) || !isPending(order, fresh) || !canPrint()) return;
      const fromApp = isAppPending(order, fresh);
      if (!fromApp && !isBorneKitchenPrintEnabled()) return;
      // Commande app sur une caisse au bon cuisine coupé : elle attend 30 s. Une caisse qui imprime la
      // cuisine la prend d'abord (sinon la cuisine ne recevait jamais rien) ; si aucune ne l'a prise
      // (restaurant à une seule caisse, cuisine sur écran…), celle-ci imprime au moins le ticket caisse.
      if (fromApp && getSetting('print_kitchen_ticket', 'true') === 'false') {
        // Ni bon cuisine ni ticket caisse automatiques : cette caisse ne s'en occupe jamais
        if (getSetting('auto_print_receipt', 'true') === 'false') return;
        const seen = firstSeen.get(key);
        if (seen === undefined) {
          firstSeen.set(key, Date.now());
          setTimeout(() => { handle(order, fresh); }, KITCHEN_OFF_WAIT_MS + 500);
          return;
        }
        if (Date.now() - seen < KITCHEN_OFF_WAIT_MS) return;
      }
      const tried = attempts.get(key);
      if (tried && tried.n >= MAX_ATTEMPTS) {
        if (Date.now() - tried.at < PAUSE_MS) return;
        attempts.delete(key);
      }
      busy.add(key);
      try {
        if (!(await hasRealPrinter())) return;
        // Réservation : une seule caisse obtient la commande
        let claim = supabase
          .from('orders')
          .update({ kitchen_printed_at: new Date().toISOString() })
          .eq('id', order.id)
          .eq('restaurant_id', restaurantId)
          .is('kitchen_printed_at', null)
          .neq('status', 'Annulée');
        claim = fromApp ? claim.eq('order_origin', 'app') : claim.not('kitchen_print_requested_at', 'is', null);
        const { data: claimed, error } = await claim.select('*');
        if (!error) firstSeen.delete(key);
        if (error || !claimed || claimed.length === 0) return;
        let ok = false;
        try {
          ok = fromApp
            ? await printAppOrderTickets(claimed[0], restaurantId)
            : await printBorneKitchenTicket(claimed[0], restaurantId);
        } catch {
          ok = false; // ticket illisible, imprimante qui plante… : la réservation est rendue
        }
        if (!ok) {
          const n = (attempts.get(key)?.n || 0) + 1;
          attempts.set(key, { n, at: Date.now() });
          // Rendue : cette caisse (ou une autre) réessaiera. Un 2e essai si le réseau a coupé.
          const release = () => supabase.from('orders').update({ kitchen_printed_at: null }).eq('id', order.id);
          const { error: relErr } = await release();
          if (relErr) await release();
          // Les autres caisses du restaurant essaient tout de suite (elles ont peut-être une imprimante qui marche)
          sendSignal('impression');
          if (n >= MAX_ATTEMPTS) {
            toast.error(`Ticket cuisine ${claimed[0].order_number || ''} (${fromApp ? 'app' : 'borne'}) non imprimé : vérifiez l'imprimante cuisine`, { duration: 15000, position: 'bottom-left' });
          }
        }
      } finally {
        busy.delete(key);
      }
    };

    let lastSweep = 0;
    const live = () => ordersLiveConnected(restaurantId);
    const sweep = async () => {
      if (stopped || !canPrint()) return;
      lastSweep = Date.now();
      if (isBorneKitchenPrintEnabled()) {
        const since = new Date(Date.now() - WINDOW_MINUTES * 60000).toISOString();
        const { data } = await supabase
          .from('orders')
          .select(SWEEP_COLUMNS)
          .eq('restaurant_id', restaurantId)
          .is('kitchen_printed_at', null)
          .gte('kitchen_print_requested_at', since)
          .order('kitchen_print_requested_at', { ascending: true })
          .limit(20);
        for (const o of data || []) await handle(o);
      }
      // Commandes appli pas encore imprimées (notification en direct perdue, caisse rallumée…)
      const { data: appOrders } = await supabase
        .from('orders')
        .select(SWEEP_COLUMNS)
        .eq('restaurant_id', restaurantId)
        .eq('order_origin', 'app')
        .is('kitchen_printed_at', null)
        .neq('status', 'Annulée')
        .gte('created_at', new Date(Date.now() - 24 * 3600000).toISOString())
        .or(`created_at.gte.${new Date(appWindowStart()).toISOString()},scheduled_time.gte.${new Date(appWindowStart()).toISOString()}`)
        .order('created_at', { ascending: true })
        .limit(20);
      for (const o of appOrders || []) await handle(o);
    };

    const stopLive = subscribeOrders(restaurantId, (c) => {
      if (c.eventType === 'INSERT') handle(c.new, true);
      // Commande borne payée après INSERT (TPE / paiement borne) : impression cuisine immédiate (0 requête si non concernée)
      else if (c.eventType === 'UPDATE' && c.new?.kitchen_print_requested_at && !c.new?.kitchen_printed_at) handle(c.new, false);
      // Direct rétabli après une coupure ou bascule : on rattrape tout de suite ce qui a pu passer
      else if (c.eventType === 'RESYNC' && lastSweep > 0) sweep();
    });

    // Impression ratée sur une autre caisse : celle-ci relit tout de suite les commandes en attente
    let signalTimer: ReturnType<typeof setTimeout> | null = null;
    const stopSignal = onSignal((kind) => {
      if (kind !== 'impression' || signalTimer) return;
      signalTimer = setTimeout(() => { signalTimer = null; void sweep(); }, 1500);
    });

    const periodic = () => {
      const retrying = Array.from(attempts.values()).some(a => Date.now() - a.at < 10 * 60000);
      if (live() && !retrying && Date.now() - lastSweep < LIVE_SWEEP_MS) return;
      sweep();
    };
    sweep();
    const timer = setInterval(periodic, POLL_MS);
    const onSetting = () => sweep();
    window.addEventListener('borne_kitchen_setting_changed', onSetting);
    // Papier remis, câble rebranché : pas d'attente des 2 minutes
    const onRevenue = () => { attempts.clear(); void sweep(); };
    window.addEventListener(IMPRIMANTE_REVENUE, onRevenue);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('borne_kitchen_setting_changed', onSetting);
      window.removeEventListener(IMPRIMANTE_REVENUE, onRevenue);
      stopLive();
      stopSignal();
      if (signalTimer) clearTimeout(signalTimer);
    };
  }, [restaurantId, active]);
};
