// Tickets cuisine des commandes PAYÉES À LA BORNE, imprimés par la caisse.
//
// Une commande payée à la borne n'est jamais encaissée ici : son ticket cuisine ne sortait
// que si la borne avait sa propre imprimante. La base marque ces commandes « à imprimer »
// (docs/tickets-cuisine-borne.sql) ; chaque caisse allumée écoute les nouvelles commandes,
// RÉSERVE la commande (une seule caisse y arrive, même avec plusieurs caisses) puis l'imprime.
// Impression ratée (imprimante éteinte…) : la réservation est rendue et la caisse réessaie.

import { useEffect } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabaseClient';
import { buildKitchenReceiptPayload, fetchOptionGroupMapping, kitchenCustomerName, flattenTicketComment } from '@/lib/orderFormatter';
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
const POLL_MS = 20000;       // filet de sécurité si une notification en direct est perdue
const MAX_ATTEMPTS = 3;
const PAUSE_MS = 120000;     // après 3 échecs : nouvel essai 2 minutes plus tard (imprimante rallumée)

const getSetting = (key: string, fallback: any) => {
  const api = (window as any).electronAPI;
  if (api?.getSetting) return api.getSetting(key, fallback);
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
};

const typeLabel = (id: string) =>
  id === ORDER_TYPE_ID.EMPORTER ? 'EMPORTER' : id === ORDER_TYPE_ID.LIVRAISON ? 'LIVRAISON' : 'SUR PLACE';

const isPending = (o: any) => o && o.kitchen_print_requested_at && !o.kitchen_printed_at && o.status !== 'Annulée';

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
  const printerName = getSetting('imprimante_cuisine', undefined) || undefined;
  try {
    const res = await api.printReceipt(payload, printerName);
    return !!res?.success;
  } catch {
    return false;
  }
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

    const handle = async (order: any) => {
      const key = String(order?.id ?? '');
      if (!key || stopped || busy.has(key) || !isPending(order) || !isBorneKitchenPrintEnabled() || !canPrint()) return;
      const tried = attempts.get(key);
      if (tried && tried.n >= MAX_ATTEMPTS) {
        if (Date.now() - tried.at < PAUSE_MS) return;
        attempts.delete(key);
      }
      busy.add(key);
      try {
        // Réservation : une seule caisse obtient la commande
        const { data: claimed, error } = await supabase
          .from('orders')
          .update({ kitchen_printed_at: new Date().toISOString() })
          .eq('id', order.id)
          .eq('restaurant_id', restaurantId)
          .is('kitchen_printed_at', null)
          .not('kitchen_print_requested_at', 'is', null)
          .neq('status', 'Annulée')
          .select('*');
        if (error || !claimed || claimed.length === 0) return;
        const ok = await printBorneKitchenTicket(claimed[0], restaurantId);
        if (!ok) {
          const n = (attempts.get(key)?.n || 0) + 1;
          attempts.set(key, { n, at: Date.now() });
          // Rendue : cette caisse (ou une autre) réessaiera
          await supabase.from('orders').update({ kitchen_printed_at: null }).eq('id', order.id);
          if (n >= MAX_ATTEMPTS) {
            toast.error(`Ticket cuisine ${claimed[0].order_number || ''} (borne) non imprimé : vérifiez l'imprimante cuisine`, { duration: 15000 });
          }
        }
      } finally {
        busy.delete(key);
      }
    };

    const sweep = async () => {
      if (stopped || !isBorneKitchenPrintEnabled() || !canPrint()) return;
      const since = new Date(Date.now() - WINDOW_MINUTES * 60000).toISOString();
      const { data } = await supabase
        .from('orders')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .is('kitchen_printed_at', null)
        .gte('kitchen_print_requested_at', since)
        .order('kitchen_print_requested_at', { ascending: true })
        .limit(20);
      for (const o of data || []) await handle(o);
    };

    const channel = supabase
      .channel(`borne-kitchen-${restaurantId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders', filter: `restaurant_id=eq.${restaurantId}` },
        (payload: any) => { handle(payload.new); })
      .subscribe();

    sweep();
    const timer = setInterval(sweep, POLL_MS);
    const onSetting = () => sweep();
    window.addEventListener('borne_kitchen_setting_changed', onSetting);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('borne_kitchen_setting_changed', onSetting);
      supabase.removeChannel(channel);
    };
  }, [restaurantId, active]);
};
