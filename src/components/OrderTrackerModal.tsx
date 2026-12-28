// @ts-nocheck
import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { supabase, RESTAURANT_ID, getActiveRestaurantId } from '@/lib/supabaseClient';
import { subscribeOrders, ordersLiveConnected } from '@/lib/ordersLive';
import { useStand, standPartnerIds, standRestaurantName, isPartnerOrder, encaisserCommandeStand } from '@/lib/stand';
import { 
  Calendar, 
  Clock, 
  X, 
  Search, 
  ChevronDown, 
  ChevronUp, 
  ShoppingBag, 
  ChevronLeft, 
  ChevronRight, 
  CreditCard, 
  Trash2, 
  Banknote,
  MessageSquare,
  MapPin,
  Info,
  Bike
} from 'lucide-react';
import { toast } from 'sonner';
import { claimTickets } from '@/lib/borneKitchenPrint';
import { getFormattedOrderOptions, fetchOptionGroupMapping, buildReceiptPayloadFromOrder, buildClientReceiptPayload, buildKitchenReceiptPayload, kitchenCustomerName, stripComplementFromAddress, flattenTicketComment, plannedForLabel } from '@/lib/orderFormatter';
import { getActiveRestoId } from '@/lib/loyaltyPoints';
import { mapOrderItemsForTill, extractOrderItems, orderItemName } from '@/lib/loadedOrderPricing';
import { PaymentModal } from '@/pages/Caisse';
import { ORDER_TYPE_ID } from '@/lib/orderTypes';
import { requirePermission } from '@/components/PermissionGate';
import { staffOrderFields, logAction } from '@/lib/staff';
import { chargeKey, chargeLabel, clearCharge, getCharge, resolvePendingCharge, setCharge } from '@/lib/cardCharge';
import { ORDER_STATE_COLUMNS, isCancelledState, isSamePayment, pendingSince, aReglerAuStand } from '@/lib/orderGuards';
import SumUpSoloPayment, { type SoloPaymentOutcome } from '@/components/SumUpSoloPayment';
import { getSelectedReader, isSoloEnabled } from '@/services/sumupSolo';
import { HelpButton } from '@/components/help/HelpCenter';
import { LectureRatee } from '@/components/LectureRatee';
import { StudioSheet, StudioCard, StudioRow, StudioButton } from '@/components/ui/studio';

interface OrderTrackerModalProps {
  onClose: () => void;
  onLoadOrder: (orderDetails: any[], orderId: string | number, orderType?: string, clientInfo?: any, isFromCaisse?: boolean) => void;
  restaurantName?: string;
}

// 🟢 CALCUL DU TOTAL DE LIGNE (GARANTI SANS DOUBLE COMPTAGE)
// Lecture des réglages depuis la même source que l'écran Réglages
// (fichier Electron en priorité, localStorage en secours sur le Web)
const getSecureSetting = (key: string, defaultValue: any) => {
  if ((window as any).electronAPI?.getSetting) {
    return (window as any).electronAPI.getSetting(key, defaultValue);
  }
  const local = localStorage.getItem(key);
  if (local === null || local === undefined) return defaultValue;
  return local;
};

const getItemTotal = (item: any, groupMapping: Record<string, string> = {}) => {
  if (!item) return 0;
  if (item.isReward || item.is_reward) return 0;

  const qty = Number(item.quantity) || 1;

  if (item.total_price !== undefined && item.total_price !== null && !isNaN(Number(item.total_price))) {
    return Number(item.total_price);
  }
  if (item.totalPrice !== undefined && item.totalPrice !== null && !isNaN(Number(item.totalPrice))) {
    return Number(item.totalPrice);
  }
  if (item.total !== undefined && item.total !== null && !isNaN(Number(item.total))) {
    return Number(item.total);
  }
  if (item.item_total !== undefined && item.item_total !== null && !isNaN(Number(item.item_total))) {
    return Number(item.item_total);
  }

  const groups = getFormattedOrderOptions(item, groupMapping);
  const optsPrice = groups.flatMap(g => g.items).reduce((sum, o) => sum + (Number(o.price) || 0), 0);

  const directPrice = item.price !== undefined ? parseFloat(item.price) : (item.unit_price !== undefined ? parseFloat(item.unit_price) : undefined);
  const explicitBasePrice = (item.base_price !== undefined && item.base_price !== null) 
    ? parseFloat(item.base_price) 
    : (item.product?.base_price !== undefined && item.product?.base_price !== null)
      ? parseFloat(item.product.base_price)
      : undefined;

  if (directPrice !== undefined && !isNaN(directPrice) && directPrice > 0) {
    if (explicitBasePrice !== undefined && explicitBasePrice < directPrice) {
      return directPrice * qty;
    }
    return directPrice * qty;
  }

  const base = explicitBasePrice ?? parseFloat(item.product?.price ?? 0);
  return (base + optsPrice) * qty;
};

// Lecture des lignes d'une commande : calcul commun de la caisse
const extractItemsSafely = extractOrderItems;
const extractProductName = orderItemName;

// 🟢 Détection des commandes créées depuis la caisse (numéro commençant par C)
const isCaisseOrder = (order: any): boolean => {
  if (!order) return false;
  const num = String(order.order_number || '').trim().toUpperCase();
  if (num.startsWith('C')) return true;
  const origin = String(order.order_origin || '').trim().toLowerCase();
  return origin === 'caisse';
};

const ORDER_TYPE_LABELS = {
  [ORDER_TYPE_ID.SUR_PLACE]: 'SUR PLACE',
  [ORDER_TYPE_ID.EMPORTER]: 'EMPORTER',
  [ORDER_TYPE_ID.LIVRAISON]: 'LIVRAISON'
};

/** Restaurant de cette caisse */
const myRestoId = (): string =>
  (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null)
  || localStorage.getItem('pos_restaurant_id')
  || RESTAURANT_ID;

/** Stand : la vente appartient à la société qui encaisse, son ticket client porte donc son nom. Hors stand : rien. */
const vendeur = (order: any): { restaurant_id?: string } => (isPartnerOrder(myRestoId(), order) ? { restaurant_id: myRestoId() } : {});

const OrderTrackerModal = ({ onClose, onLoadOrder, restaurantName = "VOTRE RESTAURANT" }: OrderTrackerModalProps) => {
  const [orders, setOrders] = useState<any[]>([]);
  // Stand : les commandes borne et appli non payées de l'autre restaurant s'affichent aussi ici. Hors stand : rien ne change.
  const standInfo = useStand(myRestoId());
  const standPartnersKey = standInfo ? standPartnerIds(myRestoId()).join(',') : '';
  // Onglets : commandes à encaisser au comptoir / livraisons payées au livreur
  const [view, setView] = useState<'encaisser' | 'livraisons'>('encaisser');
  const isDeliveryOrder = (o: any) => String(o?.order_type_id || '') === ORDER_TYPE_ID.LIVRAISON;
  const deliveryOrders = orders.filter(isDeliveryOrder);
  const counterOrders = orders.filter((o) => !isDeliveryOrder(o));
  const visibleOrders = view === 'livraisons' ? deliveryOrders : counterOrders;
  // Ouverture : directement sur « Livraisons » s'il n'y a que des livraisons à régler
  const autoTabDoneRef = useRef(false);
  useEffect(() => {
    if (autoTabDoneRef.current || orders.length === 0) return;
    autoTabDoneRef.current = true;
    if (counterOrders.length === 0 && deliveryOrders.length > 0) setView('livraisons');
  }, [orders, counterOrders.length, deliveryOrders.length]);
  const [isLoading, setIsLoading] = useState(true);
  const [lectureRatee, setLectureRatee] = useState(false);
  const [expandedOrderId, setExpandedOrderId] = useState<string | number | null>(null);
  const [paymentOrder, setPaymentOrder] = useState<any | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  // Verrou anti double-appui : empêche de payer (et d'imprimer) deux fois la même commande
  const payingOrderIdsRef = useRef<Set<string>>(new Set());

  // Fenêtre de la caisse à la place des boîtes du système : reste à l'écran jusqu'au toucher
  const [sheet, setSheet] = useState<null | { title: string; text?: string; confirmLabel?: string; onConfirm?: () => void }>(null);

  // Tickets qui ne sont pas sortis : gardés à l'écran avec la raison et « Réimprimer »
  const [printFails, setPrintFails] = useState<{ key: string; kind: 'client' | 'cuisine'; order: any; label: string; reason: string }[]>([]);
  const [reprinting, setReprinting] = useState(false);
  const notePrint = (kind: 'client' | 'cuisine', order: any, ok: boolean, reason: string = '') => {
    const key = `${kind}:${order?.id}`;
    setPrintFails(prev => {
      const rest = prev.filter(f => f.key !== key);
      if (ok) return rest;
      const label = `${kind === 'cuisine' ? 'Bon cuisine' : 'Ticket client'} #${order?.order_number || String(order?.id ?? '').slice(0, 4)}`;
      return [...rest, { key, kind, order, label, reason }];
    });
  };

  // Encaissement sans fenêtre de confirmation : le premier appui arme le bouton (4 s), le second encaisse
  const [armedPay, setArmedPay] = useState<string | null>(null);
  const armedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (armedTimerRef.current) clearTimeout(armedTimerRef.current); }, []);
  /** true = second appui sur le même bouton : on encaisse */
  const confirmTap = (key: string): boolean => {
    if (armedTimerRef.current) clearTimeout(armedTimerRef.current);
    if (armedPay === key) { setArmedPay(null); return true; }
    setArmedPay(key);
    armedTimerRef.current = setTimeout(() => setArmedPay(null), 4000);
    return false;
  };
  const armedLabel = (order: any) => `Confirmer ${(Number(order?.total_price) || 0).toFixed(2)} €`;

  // TPE SumUp Solo : même fonctionnement que l'encaissement de la caisse.
  // Sans TPE Solo réglé sur cette caisse, rien ne change (validation directe comme avant).
  const [soloPayment, setSoloPayment] = useState<null | {
    reader: { id: string; name: string };
    amountCents: number;
    resolve: (outcome: SoloPaymentOutcome) => void;
  }>(null);

  /** Part CB d'un mode de paiement (« Carte bancaire » = tout, « Fractionné (CB: 12.50€ + …) » = la part CB) */
  const cardCentsFor = (method: string, total: number) => {
    if (method === 'Carte bancaire') return Math.max(0, Math.round(Number(total || 0) * 100));
    const part = String(method || '').match(/CB: (\d+(?:\.\d+)?)/);
    return part ? Math.round(parseFloat(part[1]) * 100) : 0;
  };

  /**
   * Fait payer la part CB sur le TPE avant de valider la commande.
   * Renvoie null si le paiement n'a pas abouti (rien ne doit être validé),
   * sinon le paiement à enregistrer (code vide si pas de TPE / pas de part CB).
   * Carte déjà débitée pour cette commande (enregistrement raté) : reprise sans deuxième débit.
   */
  const chargeOnTerminal = async (
    order: any, method: string, cashAmount: number, isDelivery: boolean
  ): Promise<{ code: string; method: string; cashAmount: number } | null> => {
    const key = chargeKey(order.id);
    const plain = { code: '', method, cashAmount };
    const pending = getCharge(key);
    if (pending) {
      const choice = resolvePendingCharge(key, Math.round(Number(order.total_price || 0) * 100), (m) => window.confirm(m));
      if (choice === 'stop') return null;
      if (choice === 'use') return { code: pending.code || '', method: pending.method, cashAmount: pending.cashAmount };
    }
    const cardCents = isDelivery ? 0 : cardCentsFor(method, order.total_price);
    const reader = isSoloEnabled() ? getSelectedReader() : null;
    if (!reader || cardCents <= 0) return plain;
    // Jamais débiter une commande déjà encaissée ailleurs entre-temps
    const { data: current, error } = await supabase.from('orders').select('is_paid, payment_status, status').eq('id', order.id).maybeSingle();
    if (error) { toast.error("Vérification de la commande impossible : réessayez"); return null; }
    if (!current || current.is_paid || current.payment_status === 'paid' || current.status === 'Annulée') {
      toast.error(!current ? "Commande introuvable" : current.status === 'Annulée' ? "Commande annulée entre-temps" : "Commande déjà encaissée");
      if (current?.is_paid || current?.payment_status === 'paid') setOrders(prev => prev.filter(o => o.id !== order.id));
      return null;
    }
    const outcome = await new Promise<SoloPaymentOutcome>((resolve) => {
      setSoloPayment({ reader, amountCents: cardCents, resolve });
    });
    setSoloPayment(null);
    if (!outcome.ok) return null;
    // Carte validée à la main (résultat du TPE illisible) : pas de code de transaction, trace au journal
    if (outcome.manual) logAction('validation_manuelle_tpe', { orderId: order.id, details: { montant: cardCents / 100, tpe: reader.name, numero: order.order_number || null } });
    setCharge(key, { cents: cardCents, totalCents: Math.round(Number(order.total_price || 0) * 100), method, cashAmount, code: outcome.code || null, at: Date.now() });
    return { ...plain, code: outcome.code || '' };
  };

  /**
   * Enregistre le paiement, seulement si la commande est encore à encaisser.
   * false = payée ou annulée ailleurs entre-temps (la caissière est prévenue).
   */
  const savePayment = async (order: any, payload: any): Promise<boolean> => {
    if (isPartnerOrder(myRestoId(), order)) return saveStandPayment(order, payload);
    const key = chargeKey(order.id);
    const { data: updated, error } = await supabase
      .from('orders')
      .update(payload)
      .eq('id', order.id)
      .not('is_paid', 'is', true)
      .neq('status', 'Annulée')
      .select('id');
    if (error) throw error;
    if (!updated?.length) {
      const charge = getCharge(key);
      const { data: current, error: readErr } = await supabase.from('orders').select(ORDER_STATE_COLUMNS).eq('id', order.id).maybeSingle();
      if (readErr) throw readErr;
      // Même paiement carte déjà enregistré (réponse perdue) : c'est bon
      if (!charge || !current || !isSamePayment(current as any, { ...payload, total_price: order.total_price, cash_amount: payload.cash_amount ?? (current as any).cash_amount })) {
        toast.error(!current ? "Commande introuvable" : isCancelledState(current as any) ? "Commande annulée entre-temps" : "Commande déjà encaissée");
        if (charge) {
          logAction('correction', { orderId: order.id, details: { carte_debitee: charge.cents / 100, code_tpe: charge.code, bloque: true } });
          setSheet({ title: 'Carte débitée en trop', text: `${chargeLabel(charge)}. Remboursez le client depuis SumUp.` });
        }
        if (current) setOrders(prev => prev.filter(o => o.id !== order.id));
        return false;
      }
    }
    clearCharge(key);
    return true;
  };

  /**
   * Stand : commande borne de l'autre restaurant. La base la fait passer dans le restaurant de cette caisse
   * (restaurant, session, paiement en une seule opération). false = encaissée ou annulée ailleurs entre-temps.
   */
  const saveStandPayment = async (order: any, payload: any): Promise<boolean> => {
    const key = chargeKey(order.id);
    const result = await encaisserCommandeStand(order.id, myRestoId(), payload);
    if (result?.ok) {
      clearCharge(key);
      return true;
    }
    if (result?.raison === 'caisse_fermee') {
      toast.error("Veuillez ouvrir la caisse d'abord !");
      return false;
    }
    const charge = getCharge(key);
    // Même paiement carte déjà enregistré ici (réponse perdue) : c'est bon
    if (charge && result?.raison === 'deja_encaissee') {
      const { data: current } = await supabase.from('orders').select(ORDER_STATE_COLUMNS).eq('id', order.id).maybeSingle();
      if (current && isSamePayment(current as any, { ...payload, total_price: order.total_price, cash_amount: payload.cash_amount ?? (current as any).cash_amount })) {
        clearCharge(key);
        return true;
      }
    }
    toast.error(result?.raison === 'annulee' ? "Commande annulée entre-temps"
      : result?.raison === 'introuvable' ? "Commande introuvable"
      : "Commande déjà encaissée");
    if (charge) {
      logAction('correction', { orderId: order.id, details: { carte_debitee: charge.cents / 100, code_tpe: charge.code, bloque: true } });
      setSheet({ title: 'Carte débitée en trop', text: `${chargeLabel(charge)}. Remboursez le client depuis SumUp.` });
    }
    setOrders(prev => prev.filter(o => o.id !== order.id));
    return false;
  };
  const [optionGroupMapping, setOptionGroupMapping] = useState<Record<string, string>>({});
  
  const getLocalToday = () => {
    const today = new Date();
    const offset = today.getTimezoneOffset() * 60000;
    return new Date(today.getTime() - offset).toISOString().split('T')[0];
  };

  const [filterDate, setFilterDate] = useState(getLocalToday());
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');

  const filterDateRef = useRef(filterDate);
  const sortOrderRef = useRef(sortOrder);
  filterDateRef.current = filterDate;
  sortOrderRef.current = sortOrder;

  const sessionOpenCacheRef = useRef<{ restoId: string; at: number; openedAt: string | null } | null>(null);

  /** Session ouverte où compter le paiement. Sinon dit pourquoi et rend null : rien n'est débité */
  const resolveActiveSessionId = async (restoId: string): Promise<string | null> => {
    // L'ancienne clé « pos_session_id » n'est plus lue : plus rien ne l'écrit, elle ne pouvait désigner
    // qu'une session déjà clôturée (paiement dans aucun Z)

    // Lecture ratée (coupure) : on ne sait pas si la caisse est ouverte, et un paiement ne pourrait pas être enregistré
    const { data, error } = await supabase
      .from('cash_sessions')
      .select('id')
      .eq('restaurant_id', restoId)
      .eq('status', 'OPEN')
      .is('closed_at', null)
      .order('opened_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      toast.error("Pas d'internet, réessayez");
      return null;
    }
    if (!data?.id) toast.error("Veuillez ouvrir la caisse d'abord !");
    return data?.id || null;
  };

  const fetchPendingOrders = async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const activeRestoId = (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null) 
        || localStorage.getItem('pos_restaurant_id') 
        || RESTAURANT_ID;
      
      if (!activeRestoId || activeRestoId === 'undefined' || activeRestoId === 'null') {
        toast.error("Caisse non reliée à un restaurant");
        setIsLoading(false);
        return;
      }

      const currentDate = filterDateRef.current;
      const [year, month, day] = currentDate.split('-').map(Number);
      const startOfDayLocal = new Date(year, month - 1, day, 0, 0, 0, 0);
      const endOfDayLocal = new Date(year, month - 1, day, 23, 59, 59, 999);

      let startOfDay = startOfDayLocal.toISOString();
      // Aujourd'hui : un service qui passe minuit garde ses commandes à encaisser
      if (currentDate === getLocalToday()) {
        // Heure d'ouverture de la caisse gardée 5 min : relue à chaque changement de commande sinon
        const c = sessionOpenCacheRef.current;
        if (!c || c.restoId !== activeRestoId || Date.now() - c.at > 5 * 60000) {
          const { data: openSession, error: sessionErr } = await supabase.from('cash_sessions').select('opened_at')
            .eq('restaurant_id', activeRestoId).eq('status', 'OPEN').is('closed_at', null)
            .order('opened_at', { ascending: false }).limit(1).maybeSingle();
          if (!sessionErr) sessionOpenCacheRef.current = { restoId: activeRestoId, at: Date.now(), openedAt: (openSession as any)?.opened_at ?? null };
        }
        startOfDay = pendingSince(sessionOpenCacheRef.current?.openedAt);
      }
      const endOfDay = endOfDayLocal.toISOString();

      const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('restaurant_id', activeRestoId)
        .eq('is_paid', false) 
        .neq('status', 'Annulée') 
        .gte('created_at', startOfDay)
        .lte('created_at', endOfDay)
        .order('created_at', { ascending: sortOrderRef.current === 'asc' });

      if (error) throw error;
      setLectureRatee(false);
      // Stand : commandes borne et appli non payées de l'autre restaurant (aucune requête en plus hors stand)
      const partners = standPartnerIds(activeRestoId);
      if (partners.length > 0) {
        const { data: partnerData, error: partnerErr } = await aReglerAuStand(supabase
          .from('orders')
          .select('*')
          .in('restaurant_id', partners)
          .eq('is_paid', false)
          .neq('status', 'Annulée')
          .gte('created_at', startOfDay)
          .lte('created_at', endOfDay));
        const asc = sortOrderRef.current === 'asc';
        setOrders(prev => {
          // Lecture ratée (coupure) : on garde les commandes de l'autre restaurant déjà affichées
          const autres = partnerErr ? prev.filter(o => isPartnerOrder(activeRestoId, o)) : (partnerData || []);
          return [...(data || []), ...autres].sort((a: any, b: any) => {
            const d = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
            return asc ? d : -d;
          });
        });
        return;
      }
      setOrders(data || []);
    } catch (e) {
      setLectureRatee(true);
      if (!silent) toast.error("Erreur lors de la récupération des commandes");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    const loadMapping = async () => {
      if (orders.length === 0) return;

      const activeRestoId = (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null) 
        || localStorage.getItem('pos_restaurant_id') 
        || RESTAURANT_ID;

      const allItems = orders.flatMap(o => extractItemsSafely(o.order_details));
      const mapping = await fetchOptionGroupMapping(allItems, activeRestoId);
      setOptionGroupMapping(mapping);
    };

    loadMapping();
  }, [orders]);

  useEffect(() => { 
    fetchPendingOrders(); 
  }, [filterDate, sortOrder]);

  // Filet de sécurité si le temps réel décroche : relecture discrète toutes les 60 s et au retour de veille
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') fetchPendingOrders(true); };
    const timer = window.setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);

  useEffect(() => {
    const activeRestoId = (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null) 
      || localStorage.getItem('pos_restaurant_id') 
      || RESTAURANT_ID;

    // Rafale d'événements → un seul rechargement
    let reloadTimer: ReturnType<typeof setTimeout> | null = null;
    const onChange = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { reloadTimer = null; fetchPendingOrders(true); }, 600);
    };
    const stopLive = subscribeOrders(activeRestoId, onChange);
    // Stand : une commande encaissée par l'autre caisse change de restaurant, son signal arrive sur le canal de l'autre
    const partners = standPartnersKey ? standPartnersKey.split(',') : [];
    const stopPartners = partners.map(p => subscribeOrders(p, onChange));
    if (partners.length > 0) fetchPendingOrders(true);

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      stopLive();
      stopPartners.forEach(stop => stop());
    };
  }, [standPartnersKey]);

  const changeDay = (days: number) => {
    const [year, month, day] = filterDate.split('-').map(Number);
    const date = new Date(year, month - 1, day + days);
    const newDateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const todayStr = getLocalToday();

    if (newDateStr > todayStr) return;
    setFilterDate(newDateStr);
    setExpandedOrderId(null);
  };

  const getFormattedDateLabel = () => {
    const todayStr = getLocalToday();
    if (filterDate === todayStr) return "Aujourd'hui";
    
    const today = new Date();
    const offset = today.getTimezoneOffset() * 60000;
    const yesterday = new Date(today.getTime() - offset - 86400000).toISOString().split('T')[0];
    if (filterDate === yesterday) return "Hier";

    const [year, month, day] = filterDate.split('-').map(Number);
    const targetDate = new Date(year, month - 1, day);
    return targetDate.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  };

  const toggleExpand = (id: string | number) => setExpandedOrderId(prev => prev === id ? null : id);

  const handleSelectOrder = async (order: any) => {
    if (!(await requirePermission('rouvrir'))) return;
    // Stand : la commande de l'autre restaurant s'encaisse directement (bouton Encaisser), sans passer par le panier
    if (isPartnerOrder(myRestoId(), order)) {
      toast.error("Commande de l'autre restaurant : encaissez-la directement");
      return;
    }
    // Remise déjà appliquée (code promo de l'appli, borne) : le ticket recalcule le total depuis les lignes
    // et la remise disparaîtrait. Elle s'encaisse ici, à son montant.
    if (Number(order.discount_amount) > 0) {
      toast.error("Commande avec remise : encaissez-la ici");
      return;
    }
    let items = [];
    try {
      // Calcul commun (aussi vérifié par « npm run verif:encaissement »)
      items = mapOrderItemsForTill(order, optionGroupMapping);
    } catch (e) {
      toast.error("Format de commande invalide");
      return;
    }
    
    if (items.length === 0) {
      toast.error("La commande est vide ou illisible");
      return;
    }

    const resolvedOrderType = ORDER_TYPE_LABELS[order.order_type_id] || 'SUR PLACE';

    const loadedComplement = order.customer_address_complement || order.address_complement || '';
    const clientInfo = {
      name: order.customer_name || '',
      phone: order.customer_phone || '',
      address: stripComplementFromAddress(order.customer_address || '', loadedComplement),
      additionalInfo: loadedComplement,
      address_complement: loadedComplement,
      customer_address_complement: loadedComplement,
      comment: order.comment || order.notes || '',
      notes: order.comment || order.notes || '',
      fee: order.delivery_fee || 0
    };

    onLoadOrder(items, order.id, resolvedOrderType, clientInfo, isCaisseOrder(order));
    onClose();
  };

  const printOrder = async (order: any, isCash: boolean = false) => {
    if (!(window as any).electronAPI) return;

    try {
      const printerName = getSecureSetting('imprimante_caisse', undefined) || undefined;
      const orderPayloadData = await buildReceiptPayloadFromOrder(order, optionGroupMapping);

      orderPayloadData.comment = flattenTicketComment(order.comment || order.notes || '');
      orderPayloadData.customer_address_complement = order.customer_address_complement || order.address_complement || '';
      orderPayloadData.customer_address = order.customer_address || order.address || '';
      orderPayloadData.customer_name = order.customer_name || '';
      orderPayloadData.customer_phone = order.customer_phone || '';

      const res = await (window as any).electronAPI.printReceipt(orderPayloadData, printerName);
      notePrint('client', order, Boolean(res?.success), String(res?.error || ''));
    } catch (err) {
      console.error("Erreur lors de l'impression client :", err);
      notePrint('client', order, false, 'Impression impossible');
    }
  };

  // 🟢 Impression ticket cuisine sans coordonnées client (uniquement commande & préparation)
  const printKitchenTicket = async (order: any) => {
    if (!(window as any).electronAPI) return;

    try {
      const items = extractItemsSafely(order.order_details);

      const printerName = getSecureSetting('imprimante_cuisine', undefined) || undefined;
      const date = new Date(order.created_at || Date.now()).toLocaleString('fr-FR', { 
        day: '2-digit', 
        month: '2-digit', 
        year: 'numeric', 
        hour: '2-digit', 
        minute: '2-digit' 
      });
      const orderNumber = order.order_number || order.id.toString().slice(0, 4);
      
      let orderType = 'SUR PLACE';
      if (order.order_type_id === ORDER_TYPE_ID.EMPORTER) orderType = 'EMPORTER';
      if (order.order_type_id === ORDER_TYPE_ID.LIVRAISON) orderType = 'LIVRAISON';

      const kitchenPayload = buildKitchenReceiptPayload({
        orderNumber,
        orderType,
        items,
        groupMapping: optionGroupMapping,
        orderDate: date,
        comment: order.comment || order.notes || '',
        customer_name: kitchenCustomerName(order.customer_name)
      });

      kitchenPayload.comment = flattenTicketComment(order.comment || order.notes || '');

      const res = await (window as any).electronAPI.printReceipt(kitchenPayload, printerName);
      notePrint('cuisine', order, Boolean(res?.success), String(res?.error || ''));
    } catch (err) {
      console.error("Erreur API impression cuisine :", err);
      notePrint('cuisine', order, false, 'Impression impossible');
    }
  };

  const retryPrints = async () => {
    if (reprinting) return;
    setReprinting(true);
    try {
      for (const f of printFails) {
        if (f.kind === 'cuisine') await printKitchenTicket(f.order);
        else await printOrder(f.order, false);
      }
    } finally {
      setReprinting(false);
    }
  };

  /** Mode prévu pour une livraison (« CB à la livraison » / « Espèces à la livraison ») */
  const plannedDeliveryPay = (order: any): 'CB' | 'Espèces' | null => {
    const pm = String(order?.payment_method || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (pm.includes('espece') || pm.includes('cash')) return 'Espèces';
    if (pm.includes('cb') || pm.includes('carte')) return 'CB';
    return null;
  };

  /** Livraison réglée au retour du livreur : rien ne part sur le TPE (la carte a été passée sur celui du livreur) */
  const handleSettleDelivery = async (e: React.MouseEvent, order: any, method: 'CB' | 'Espèces') => {
    e.stopPropagation();
    // Un appui marquait la livraison payée : second appui demandé
    if (!confirmTap(`${order.id}:${method}`)) return;
    if (!(await requirePermission('encaisser'))) return;
    const lockKey = String(order.id);
    if (payingOrderIdsRef.current.has(lockKey)) return;
    payingOrderIdsRef.current.add(lockKey);
    try {
      const activeRestoId = getActiveRestoId(isPartnerOrder(myRestoId(), order) ? undefined : order.restaurant_id)
        || (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null)
        || localStorage.getItem('pos_restaurant_id')
        || RESTAURANT_ID;
      const activeSessionId = await resolveActiveSessionId(activeRestoId);
      if (!activeSessionId) return;
      const total = Number(order.total_price) || 0;
      const updatePayload: any = {
        is_paid: true,
        payment_status: 'paid',
        payment_method: method === 'CB' ? 'Carte bancaire' : 'Espèces',
        cash_amount: method === 'Espèces' ? total : 0,
        session_id: activeSessionId,
        ...staffOrderFields(),
      };
      // Jamais deux fois : seulement si elle est encore non payée
      const { data: updated, error } = await supabase
        .from('orders')
        .update(updatePayload)
        .eq('id', order.id)
        .not('is_paid', 'is', true)
        .neq('status', 'Annulée')
        .select('id');
      if (error) throw error;
      if (!updated || updated.length === 0) {
        toast.info('Livraison déjà réglée');
      } else {
        // Points fidélité : crédités par la base au passage en « payée » (calcul et doublons gérés par elle)
        toast.success(`Livraison #${order.order_number || String(order.id).slice(0, 4)} réglée en ${method === 'CB' ? 'CB' : 'espèces'}`);
      }
      setOrders((prev) => prev.filter((o) => o.id !== order.id));
    } catch (err) {
      toast.error("Erreur lors du règlement de la livraison");
    } finally {
      payingOrderIdsRef.current.delete(lockKey);
    }
  };

  const handleQuickPay = async (e: React.MouseEvent, order: any) => {
    e.stopPropagation();
    // Sans TPE relié, « CB » enregistre tout de suite « payée par carte » : second appui demandé.
    // Avec un TPE, sa fenêtre (montant, annulation possible) sert déjà de confirmation.
    const viaTpe = String(order?.order_type_id || '') !== ORDER_TYPE_ID.LIVRAISON
      && cardCentsFor('Carte bancaire', order.total_price) > 0
      && isSoloEnabled() && Boolean(getSelectedReader());
    if (!viaTpe && !confirmTap(`${order.id}:card`)) return;
    if (!(await requirePermission('encaisser'))) return;
    const lockKey = String(order.id);
    if (payingOrderIdsRef.current.has(lockKey)) return;
    payingOrderIdsRef.current.add(lockKey);
    try {
      const activeRestoId = getActiveRestoId(isPartnerOrder(myRestoId(), order) ? undefined : order.restaurant_id) 
        || (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null) 
        || localStorage.getItem('pos_restaurant_id') 
        || RESTAURANT_ID;

      // Le paiement doit compter dans la session OUVERTE (et pas celle où la commande a été créée)
      const activeSessionId = await resolveActiveSessionId(activeRestoId);
      if (!activeSessionId) return;

      // Commande comptoir / borne : le montant part sur le TPE. Une livraison est seulement validée.
      const isDelivery = String(order?.order_type_id || '') === ORDER_TYPE_ID.LIVRAISON;
      const paid = await chargeOnTerminal(order, 'Carte bancaire', 0, isDelivery);
      if (!paid) return;

      const updatePayload: any = { 
        is_paid: true,
        payment_status: 'paid',
        payment_method: paid.method,
        ...(paid.cashAmount > 0 ? { cash_amount: paid.cashAmount } : {}),
        ...(paid.code ? { sumup_transaction_id: paid.code } : {}),
        ...staffOrderFields(),
      };

      if (activeSessionId) {
        updatePayload.session_id = activeSessionId;
      }

      if (!(await savePayment(order, updatePayload))) return;

      // Points fidélité : crédités par la base au passage en « payée » (calcul et doublons gérés par elle)

      toast.success(`Commande #${order.order_number || order.id.toString().slice(0, 4)} encaissée par carte`);
      
      const isFromCaisse = isCaisseOrder(order);
      // Tickets déjà sortis à l'arrivée (commande appli…) : ni ticket client ni ticket cuisine en double
      const ticketsOut = !isFromCaisse && (await claimTickets(order.id)) === 'taken';

      const isAutoPrintReceiptEnabled = getSecureSetting('auto_print_receipt', 'true') !== 'false';
      if (isAutoPrintReceiptEnabled && (!ticketsOut || isPartnerOrder(myRestoId(), order))) {
        await printOrder({ ...order, ...updatePayload, ...vendeur(order) }, false);
      }

      const isKitchenTicketEnabled = getSecureSetting('print_kitchen_ticket', 'true') !== 'false';
      
      if (isKitchenTicketEnabled && !isFromCaisse && !ticketsOut) {
        setTimeout(async () => {
          await printKitchenTicket({ ...order, ...updatePayload });
        }, 500);
      }

      setOrders(prevOrders => prevOrders.filter(o => o.id !== order.id));
    } catch (err) {
      toast.error("Erreur lors de l'encaissement rapide");
    } finally {
      payingOrderIdsRef.current.delete(lockKey);
    }
  };

  const handleOpenCashPaymentModal = async (e: React.MouseEvent, order: any) => {
    e.stopPropagation();
    if (!(await requirePermission('encaisser'))) return;
    setPaymentOrder(order);
    setIsPaymentModalOpen(true);
  };

  const handleCashPaymentConfirm = async (method: string, cashAmount: number) => {
    if (!paymentOrder) return;
    const lockKey = String(paymentOrder.id);
    if (payingOrderIdsRef.current.has(lockKey)) return;
    payingOrderIdsRef.current.add(lockKey);
    setIsProcessing(true);
    try {
      const activeRestoId = getActiveRestoId(isPartnerOrder(myRestoId(), paymentOrder) ? undefined : paymentOrder.restaurant_id) 
        || (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null) 
        || localStorage.getItem('pos_restaurant_id') 
        || RESTAURANT_ID;

      // Le paiement doit compter dans la session OUVERTE (et pas celle où la commande a été créée)
      const activeSessionId = await resolveActiveSessionId(activeRestoId);
      if (!activeSessionId) return;

      const isDelivery = String(paymentOrder?.order_type_id || '') === ORDER_TYPE_ID.LIVRAISON;
      const paid = await chargeOnTerminal(paymentOrder, method, cashAmount, isDelivery);
      if (!paid) return;
      method = paid.method;
      cashAmount = paid.cashAmount;

      const updatePayload: any = {
        is_paid: true,
        payment_status: 'paid',
        payment_method: method,
        cash_amount: cashAmount,
        ...(paid.code ? { sumup_transaction_id: paid.code } : {}),
        ...staffOrderFields(),
      };

      if (activeSessionId) {
        updatePayload.session_id = activeSessionId;
      }

      if (!(await savePayment(paymentOrder, updatePayload))) {
        setIsPaymentModalOpen(false);
        setPaymentOrder(null);
        return;
      }

      // Points fidélité : crédités par la base au passage en « payée » (calcul et doublons gérés par elle)

      toast.success(`Commande #${paymentOrder.order_number || paymentOrder.id.toString().slice(0, 4)} encaissée`);

      const isCashPayment = String(method).toLowerCase().includes('espece') || 
                            String(method).toLowerCase().includes('cash') || 
                            String(method).toLowerCase() === 'counter' || 
                            cashAmount > 0;
      if (isCashPayment && (window as any).electronAPI?.openDrawer) {
        const printerName = getSecureSetting('imprimante_caisse', undefined) || undefined;
        (window as any).electronAPI.openDrawer(printerName);
      }

      const updatedOrder = { ...paymentOrder, ...updatePayload };
      const isFromCaisse = isCaisseOrder(paymentOrder);
      // Tickets déjà sortis à l'arrivée (commande appli…) : ni ticket client ni ticket cuisine en double
      const ticketsOut = !isFromCaisse && (await claimTickets(paymentOrder.id)) === 'taken';

      const isAutoPrintReceiptEnabled = getSecureSetting('auto_print_receipt', 'true') !== 'false';
      if (isAutoPrintReceiptEnabled && (!ticketsOut || isPartnerOrder(myRestoId(), paymentOrder))) {
        await printOrder({ ...updatedOrder, ...vendeur(paymentOrder) }, false);
      }

      const isKitchenTicketEnabled = getSecureSetting('print_kitchen_ticket', 'true') !== 'false';
      
      if (isKitchenTicketEnabled && !isFromCaisse && !ticketsOut) {
        setTimeout(async () => {
          await printKitchenTicket(updatedOrder);
        }, 500);
      }

      setOrders(prevOrders => prevOrders.filter(o => o.id !== paymentOrder.id));
      setIsPaymentModalOpen(false);
      setPaymentOrder(null);
    } catch (err) {
      console.error(err);
      toast.error("Erreur lors de l'enregistrement du paiement");
    } finally {
      payingOrderIdsRef.current.delete(lockKey);
      setIsProcessing(false);
    }
  };

  const handleDeleteOrder = async (e: React.MouseEvent, order: any) => {
    e.stopPropagation();
    if (!(await requirePermission('annuler'))) return;
    // Carte déjà débitée pour cette commande (enregistrement raté) : à dire avant d'annuler
    const charge = getCharge(chargeKey(order.id));
    setSheet({
      title: `Annuler la commande #${order.order_number || order.id.toString().slice(0, 4)} ?`,
      text: `${isPartnerOrder(myRestoId(), order) ? `Commande de ${standRestaurantName(myRestoId(), String(order.restaurant_id)) || "l'autre caisse"}. ` : ''}Elle reste visible dans l'historique.${charge ? ` Carte déjà débitée : ${chargeLabel(charge)}. Remboursez le client depuis SumUp.` : ''}`,
      confirmLabel: 'Oui, annuler',
      onConfirm: () => cancelOrderNow(order),
    });
  };

  const cancelOrderNow = async (order: any) => {
    const charge = getCharge(chargeKey(order.id));
    try {
      // Plus de suppression définitive : la commande est conservée avec le statut « Annulée »
      // (exclue du ticket Z et des listes en cours, visible dans l'historique)
      // Seulement si elle n'a pas été encaissée entre-temps (sinon : annulation avec remboursement, depuis l'historique)
      const { data: cancelled, error } = await supabase
        .from('orders')
        .update({ status: 'Annulée' })
        .eq('id', order.id)
        .not('is_paid', 'is', true)
        .neq('status', 'Annulée')
        .select('id');
      if (error) throw error;
      if (!cancelled?.length) {
        toast.error("Déjà encaissée ou annulée : voir l'historique");
        fetchPendingOrders(true);
        return;
      }
      toast.success("Commande annulée");
      logAction('annulation', { orderId: order.id, details: { numero: order.order_number || null, total: order.total_price ?? null, ...(charge ? { carte_debitee: charge.cents / 100, code_tpe: charge.code } : {}) } });
      setOrders(prevOrders => prevOrders.filter(o => o.id !== order.id));
    } catch (err: any) {
      console.error("Annulation refusée :", err?.code, err?.message, err?.details);
      toast.error(`Annulation impossible : ${err?.message || 'erreur inconnue'}`);
    }
  };

  const renderOrderDetails = (detailsRaw: any, order?: any) => {
    try {
      const items = extractItemsSafely(detailsRaw);
      if (!items || items.length === 0) return <p className="text-gray-400 italic">Aucun détail disponible</p>;

      const orderComment = order?.comment || order?.notes || '';
      const orderAddress = order?.customer_address || '';
      const orderComplement = order?.customer_address_complement || order?.address_complement || '';

      return (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 mt-2 space-y-3">
          
          {(orderAddress || orderComplement) && (
            <div className="bg-white border border-gray-200 p-2.5 rounded-lg text-xs space-y-1">
              {orderAddress && (
                <div className="font-bold text-gray-700 flex items-start gap-1.5">
                  <MapPin size={13} className="text-red-500 shrink-0 mt-0.5" />
                  <span>Adresse : {orderAddress}</span>
                </div>
              )}
              {orderComplement && (
                <div className="font-bold text-amber-700 flex items-start gap-1.5 pl-5">
                  <Info size={12} className="text-amber-500 shrink-0 mt-0.5" />
                  <span>Complément : {orderComplement}</span>
                </div>
              )}
            </div>
          )}

          {orderComment && (
            <div className="p-2.5 bg-amber-50 border-2 border-amber-300 rounded-lg text-slate-950 font-black text-xs uppercase flex items-start gap-1.5 shadow-sm">
              <MessageSquare size={14} className="text-amber-700 shrink-0 mt-0.5" />
              <span>NOTE CLIENT : {orderComment}</span>
            </div>
          )}

          <div>
            <h4 className="text-xs font-black text-gray-400 uppercase tracking-widest mb-3 flex items-center gap-2">
              <ShoppingBag size={14} /> Contenu de la commande
            </h4>
            <ul className="space-y-3">
              {items.map((item: any, idx: number) => {
                const productName = extractProductName(item);
                const qty = item.quantity || 1;
                const itemTotal = getItemTotal(item, optionGroupMapping);
                const optionGroups = getFormattedOrderOptions(item, optionGroupMapping);
                
                return (
                  <li key={idx} className="flex flex-col text-sm border-b border-gray-100 last:border-0 pb-2">
                    <div className="flex justify-between items-start">
                      <div className="font-bold text-gray-700">
                        <span className="text-primary mr-2">{qty}x</span>
                        {productName}
                      </div>
                      <div className="font-black text-secondary">
                        {itemTotal.toFixed(2)} €
                      </div>
                    </div>
                    {optionGroups.length > 0 && (
                      <div className="mt-1 pl-6 space-y-1">
                        {optionGroups.map((grp, gIdx) => (
                          <div key={gIdx} className="flex flex-wrap items-baseline gap-1 text-xs text-gray-500">
                            {grp.groupName ? (
                              <span className="font-bold text-secondary uppercase text-[10px]">{grp.groupName} :</span>
                            ) : null}
                            {grp.items.map((opt, oIdx) => (
                              <span key={oIdx} className="inline">
                                <span className={opt.isSans ? "text-red-500 font-bold" : "font-medium"}>
                                  {opt.qty > 1 ? `${opt.qty}x ` : ''}{opt.name}
                                </span>
                                {opt.price > 0 && <span> (+{opt.price.toFixed(2)} €)</span>}
                                {oIdx < grp.items.length - 1 ? ', ' : ''}
                              </span>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      );
    } catch (e) {
      console.error("Erreur de rendu orderDetails :", e);
      return <p className="text-red-500 text-sm">Détails illisibles</p>;
    }
  };

  const isToday = filterDate === getLocalToday();

  return createPortal(
    <div className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-sm flex items-center justify-center p-6 font-helvetica select-none">
      <div className="bg-[#F3F4F6] w-[1200px] h-[750px] max-w-[95vw] max-h-[95vh] rounded-[1.5rem] shadow-2xl flex flex-col overflow-hidden border border-white/20">
        
        {/* EN-TÊTE : Titre et Filtres */}
        <div className="bg-white border-b border-gray-200 p-4 lg:p-6 flex items-start justify-between gap-3 flex-shrink-0">
          <div className="flex items-center gap-3 lg:gap-6 flex-wrap min-w-0">
            <h2 className="text-xl lg:text-2xl font-black text-secondary uppercase tracking-tight whitespace-nowrap">Suivi</h2>

            <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-xl border border-gray-200">
              {([
                { key: 'encaisser', label: 'À encaisser', count: counterOrders.length, Icon: CreditCard },
                { key: 'livraisons', label: 'Livraisons', count: deliveryOrders.length, Icon: Bike },
              ] as const).map(({ key, label, count, Icon }) => (
                <button
                  key={key}
                  onClick={() => { setView(key); setExpandedOrderId(null); }}
                  className={`h-11 px-3 lg:px-4 rounded-lg font-black text-sm uppercase tracking-wide whitespace-nowrap flex items-center gap-2 transition active:scale-95 ${view === key ? 'bg-white text-secondary shadow-sm' : 'text-gray-500 hover:text-secondary'}`}
                >
                  <Icon size={16} /> {label}
                  <span className={`min-w-6 h-6 px-1.5 rounded-full text-xs flex items-center justify-center ${count > 0 ? (key === 'livraisons' ? 'bg-purple-600 text-white' : 'bg-red-600 text-white') : 'bg-gray-200 text-gray-500'}`}>{count}</span>
                </button>
              ))}
            </div>
            
            <div className="flex items-center gap-3 bg-gray-50 p-1.5 rounded-xl border border-gray-200 shadow-inner">
              
              <div className="flex items-center bg-white rounded-lg shadow-sm border border-gray-200 p-1">
                <button onClick={() => changeDay(-1)} aria-label="Jour précédent" className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 hover:bg-gray-100 rounded-md transition-colors active:scale-95 text-gray-600">
                  <ChevronLeft className="w-5 h-5" />
                </button>
                
                <div className="flex items-center gap-2 px-3 justify-center min-w-[140px] whitespace-nowrap">
                  <Calendar className="text-primary w-5 h-5" />
                  <span className="font-bold text-secondary text-base capitalize">
                    {getFormattedDateLabel()}
                  </span>
                </div>

                <button onClick={() => !isToday && changeDay(1)} disabled={isToday} aria-label="Jour suivant" className={`min-w-[44px] min-h-[44px] flex items-center justify-center p-2 rounded-md transition-colors ${isToday ? 'opacity-30 cursor-not-allowed' : 'hover:bg-gray-100 active:scale-95 text-gray-600'}`}>
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>

              <button onClick={() => setSortOrder(sortOrder === 'desc' ? 'asc' : 'desc')} className="flex items-center gap-2 px-3 py-2 bg-white hover:bg-gray-100 border border-gray-200 text-secondary rounded-lg font-bold text-sm whitespace-nowrap active:scale-95 transition-all shadow-sm h-full">
                <Clock className={`w-5 h-5 ${sortOrder === 'desc' ? 'text-primary' : 'text-gray-400'}`} />
                {sortOrder === 'desc' ? 'Plus récents' : 'Plus anciens'}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
          <HelpButton section={view === 'livraisons' ? 'livraison' : 'suivi'} className="w-11 h-11 shrink-0 bg-gray-100 text-gray-500 rounded-lg flex items-center justify-center text-[18px] font-black hover:bg-gray-200 active:scale-90 transition-all cursor-pointer" />
          <button onClick={onClose} aria-label="Fermer" className="w-11 h-11 shrink-0 bg-red-100 text-red-600 rounded-lg flex items-center justify-center font-black hover:bg-red-200 active:scale-90 transition-all">
            <X size={24} />
          </button>
          </div>
        </div>

        {/* CORPS : Tableau */}
        <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
          {isLoading ? (
            <div className="h-full flex flex-col items-center justify-center space-y-3">
              <div className="animate-spin rounded-full h-12 w-12 border-b-4 border-primary"></div>
              <p className="text-gray-400 font-bold text-base">Recherche des commandes...</p>
            </div>
          ) : lectureRatee && orders.length === 0 ? (
            <LectureRatee onRetry={() => fetchPendingOrders()} />
          ) : visibleOrders.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-gray-400">
              <Search size={60} className="mb-4 opacity-20" />
              <p className="text-xl font-bold italic">
                {view === 'livraisons' ? 'Aucune livraison à régler' : 'Aucune commande en attente'} pour {getFormattedDateLabel().toLowerCase()}
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100 text-gray-400 font-black uppercase text-xs tracking-widest">
                    <th className="p-4 w-[100px]">Heure</th>
                    <th className="p-4 w-[120px]">N°</th>
                    <th className="p-4">Client / Origine</th>
                    <th className="p-4 text-right w-[110px] whitespace-nowrap">Total</th>
                    <th className="p-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {visibleOrders.map((order) => {
                    const isApp = order.order_origin?.toLowerCase() === 'app';
                    
                    const hasValidMachineId = order.machine_id && 
                      String(order.machine_id).trim() !== '' && 
                      String(order.machine_id).trim().toUpperCase() !== 'BORNE-NON-CONFIGURÉE' && 
                      String(order.machine_id).trim().toUpperCase() !== 'BORNE-NON-CONFIGUREE';

                    const isCaisse = String(order.order_origin || '').toLowerCase() === 'caisse';
                    const originLabel = hasValidMachineId 
                      ? String(order.machine_id).trim() 
                      : (isApp ? 'App' : isCaisse ? 'Caisse' : 'Borne');

                    const clientLabel = order.customer_name || `Client ${originLabel}`;
                    // Stand : nom du restaurant d'où vient la commande (borne de l'hôte)
                    const partnerName = isPartnerOrder(myRestoId(), order) ? standRestaurantName(myRestoId(), String(order.restaurant_id)) : '';
                    const typeLabel = ORDER_TYPE_LABELS[order.order_type_id] || 'SUR PLACE';

                    return (
                      <React.Fragment key={order.id}>
                        <tr onClick={() => toggleExpand(order.id)} className={`transition-colors cursor-pointer ${expandedOrderId === order.id ? 'bg-primary/5' : 'hover:bg-gray-50/80'}`}>
                          <td className="p-4 font-bold text-secondary text-base">
                            {new Date(order.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
                          </td>
                          <td className="p-4">
                            <span className="bg-gray-100 px-3 py-1.5 rounded-lg font-black text-secondary text-base border border-gray-200 shadow-sm">
                              #{order.order_number || order.id.toString().slice(0, 4)}
                            </span>
                          </td>
                          <td className="p-4">
                            <div className="font-bold text-gray-800 text-base">{clientLabel}</div>
                            <div className="flex gap-1 mt-1">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-widest ${isApp ? 'bg-blue-100 text-blue-600' : 'bg-gray-100 text-gray-700'}`}>
                                {originLabel}
                                </span>
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-widest ${typeLabel === 'LIVRAISON' ? 'bg-purple-100 text-purple-600' : typeLabel === 'EMPORTER' ? 'bg-orange-100 text-orange-600' : 'bg-green-100 text-green-600'}`}>
                                {typeLabel}
                                </span>
                                {partnerName && plannedForLabel(order) && (
                                  <span className="px-1.5 text-[11px] font-black text-secondary">{plannedForLabel(order)}</span>
                                )}
                                {partnerName && (
                                  <span className="px-1.5 text-[11px] font-semibold text-gray-500">{partnerName}</span>
                                )}
                                {/* Tickets cuisine et caisse déjà imprimés : l'encaissement ne les ressortira pas */}
                                {!isCaisse && order.kitchen_printed_at && (
                                  <span className="inline-flex items-center gap-1.5 px-1.5 text-[11px] font-semibold text-gray-500">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                    Tickets sortis
                                  </span>
                                )}
                            </div>
                            {(view === 'livraisons' || (isApp && plannedDeliveryPay(order))) && (() => {
                              const planned = plannedDeliveryPay(order);
                              const isDeliveryRow = view === 'livraisons';
                              const total = Number(order.total_price) || 0;
                              const given = Number(order.cash_amount) || 0;
                              const deliveredLabel = order.delivery_status === 'delivered' ? 'Livrée'
                                : order.delivery_status === 'in_transit' ? 'En route'
                                : order.delivery_status === 'assigned' ? 'Assignée'
                                : order.delivery_status === 'failed' ? 'Échec' : null;
                              return (
                                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                  {/* Non payée : moyen annoncé par le client dans l'appli, bien visible */}
                                  <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-sm font-black ${planned === 'CB' ? 'bg-emerald-100 text-emerald-800' : planned === 'Espèces' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600'}`}>
                                    {planned === 'CB' ? <CreditCard size={16} /> : planned === 'Espèces' ? <Banknote size={16} /> : null}
                                    {planned
                                      ? `Paiera ${planned === 'CB' ? 'par carte' : 'en espèces'}${isDeliveryRow ? ' à la livraison' : ''}`
                                      : 'Paiement non précisé'}
                                  </span>
                                  {planned === 'Espèces' && given > total + 0.001 && (
                                    <span className="px-2 py-1 rounded-md text-xs font-black bg-amber-50 text-amber-800 border border-amber-200">
                                      Paie avec {given.toFixed(2)} € · rendre {(given - total).toFixed(2)} €
                                    </span>
                                  )}
                                  {isDeliveryRow && deliveredLabel && (
                                    <span className="px-2 py-1 rounded-md text-xs font-black bg-blue-50 text-blue-700 border border-blue-100">{deliveredLabel}</span>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                          <td className="p-4 text-right font-black text-lg text-secondary whitespace-nowrap">
                            {(Number(order.total_price) || 0).toFixed(2)} €
                          </td>
                          <td className="p-4 align-middle">
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button onClick={(e) => handleDeleteOrder(e, order)} className="w-11 h-11 flex items-center justify-center bg-red-100 text-red-600 rounded-lg hover:bg-red-200 active:scale-95 transition-all shadow-sm flex-shrink-0" title="Annuler la commande" aria-label="Annuler la commande">
                              <Trash2 size={18} />
                            </button>
                            <div className={`w-11 h-11 rounded-lg flex items-center justify-center transition-all shadow-sm flex-shrink-0 ${expandedOrderId === order.id ? 'bg-secondary text-white' : 'bg-gray-100 text-gray-400'}`}>
                              {expandedOrderId === order.id ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                            </div>
                            {!isPartnerOrder(myRestoId(), order) && (
                            <button onClick={(e) => { e.stopPropagation(); handleSelectOrder(order); }} className="h-11 px-4 bg-secondary text-white rounded-lg font-black uppercase text-xs hover:bg-secondary/90 active:scale-95 transition-all shadow-sm flex items-center justify-center flex-shrink-0" title="Ouvrir en caisse">
                              Ouvrir
                            </button>
                            )}
                            {view === 'livraisons' ? (() => {
                              const planned = plannedDeliveryPay(order);
                              const mk = (m: 'CB' | 'Espèces') => {
                                const armed = armedPay === `${order.id}:${m}`;
                                const main = armed || (planned ? planned === m : true);
                                return (
                                  <button
                                    key={m}
                                    onClick={(e) => handleSettleDelivery(e, order, m)}
                                    title={`Livraison payée en ${m === 'CB' ? 'CB (TPE du livreur)' : 'espèces'}`}
                                    className={`h-11 rounded-lg font-black uppercase text-xs active:scale-95 transition-all shadow-sm flex items-center gap-1 flex-shrink-0 ${main
                                      ? `px-3 text-white ${m === 'CB' ? 'bg-[#04B855] hover:bg-[#039d48]' : 'bg-amber-500 hover:bg-amber-600'}`
                                      : 'px-2.5 bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
                                  >
                                    {m === 'CB' ? <CreditCard size={16} /> : <Banknote size={16} />}
                                    {armed ? armedLabel(order) : main ? `Payée ${m === 'CB' ? 'CB' : 'espèces'}` : (m === 'CB' ? 'CB' : 'Esp.')}
                                  </button>
                                );
                              };
                              return planned === 'Espèces' ? [mk('Espèces'), mk('CB')] : [mk('CB'), mk('Espèces')];
                            })() : (
                              (() => {
                                // Commande appli : le moyen annoncé par le client passe en premier, l'autre reste possible
                                const planned = isApp ? plannedDeliveryPay(order) : null;
                                const cash = (
                                  <button key="cash" onClick={(e) => handleOpenCashPaymentModal(e, order)} className={`h-11 rounded-lg font-black uppercase text-xs active:scale-95 transition-all shadow-sm flex items-center gap-1 flex-shrink-0 ${planned === 'CB' ? 'px-2.5 bg-gray-100 text-gray-500 hover:bg-gray-200' : 'px-3 bg-amber-500 text-white hover:bg-amber-600'}`} title="Payer en espèces (avec rendu)">
                                    <Banknote size={16} /> Espèces
                                  </button>
                                );
                                const card = (
                                  <button key="card" onClick={(e) => handleQuickPay(e, order)} className={`h-11 rounded-lg font-black uppercase text-xs active:scale-95 transition-all shadow-sm flex items-center gap-1 flex-shrink-0 ${planned === 'Espèces' && armedPay !== `${order.id}:card` ? 'px-2.5 bg-gray-100 text-gray-500 hover:bg-gray-200' : 'px-3 bg-[#04B855] text-white hover:bg-[#039d48]'}`} title="Payer directement par CB">
                                    <CreditCard size={16} /> {armedPay === `${order.id}:card` ? armedLabel(order) : 'CB'}
                                  </button>
                                );
                                return planned === 'CB' ? [card, cash] : [cash, card];
                              })()
                            )}
                          </div>
                          </td>
                        </tr>
                        {expandedOrderId === order.id && (
                          <tr className="bg-gray-50/30">
                            <td colSpan={5} className="p-4 border-t border-gray-100">
                              {renderOrderDetails(order.order_details, order)}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* PIED DE PAGE : Statistiques */}
        <div className="p-6 bg-white border-t border-gray-200 flex items-center justify-center flex-shrink-0">
            <div className="flex gap-16 items-center bg-gray-50 px-8 py-4 rounded-2xl border border-gray-200 shadow-inner">
                <div className="flex flex-col items-center">
                    <span className="text-gray-400 font-bold uppercase text-[10px] tracking-widest mb-1">{view === 'livraisons' ? 'Livraisons à régler' : 'Commandes en attente'}</span>
                    <span className="text-2xl font-black text-secondary">{lectureRatee && orders.length === 0 ? '—' : visibleOrders.length}</span>
                </div>
                <div className="w-px h-10 bg-gray-300"></div>
                <div className="flex flex-col items-center">
                    <span className="text-gray-400 font-bold uppercase text-[10px] tracking-widest mb-1">Total à encaisser</span>
                    <span className="text-3xl font-black text-orange-500">
                        {lectureRatee && orders.length === 0 ? '—' : `${visibleOrders.reduce((acc, curr) => acc + (Number(curr.total_price) || 0), 0).toFixed(2)} €`}
                    </span>
                </div>
            </div>
        </div>

        {/* MODALE DE PAIEMENT ESPÈCES */}
        <AnimatePresence>
          {isPaymentModalOpen && paymentOrder && (
            <PaymentModal
              subtotal={paymentOrder.total_price}
              themeColors={{ primary: '#04B855', secondary: '#1f2937', accent: '#FBBF24' }}
              onClose={() => {
                setIsPaymentModalOpen(false);
                setPaymentOrder(null);
              }}
              onConfirm={handleCashPaymentConfirm}
              isProcessing={isProcessing}
            />
          )}
        </AnimatePresence>

        {soloPayment && (
          <SumUpSoloPayment
            reader={soloPayment.reader}
            amountCents={soloPayment.amountCents}
            description="Caisse"
            onDone={soloPayment.resolve}
          />
        )}

        {/* Ticket non sorti : reste à l'écran jusqu'au toucher */}
        <StudioSheet
          open={printFails.length > 0}
          zIndex={1000000}
          title={printFails.length > 1 ? 'Tickets non imprimés' : 'Ticket non imprimé'}
          subtitle="L'encaissement est enregistré"
          onClose={() => setPrintFails([])}
          footer={<>
            <StudioButton onClick={() => setPrintFails([])}>Fermer</StudioButton>
            <StudioButton variant="primary" onClick={retryPrints} disabled={reprinting}>{reprinting ? 'Impression…' : 'Réimprimer'}</StudioButton>
          </>}
        >
          <StudioCard>
            {printFails.map(f => (
              <StudioRow key={f.key} label={f.label} value={f.reason || 'Non sorti'} tone="danger" />
            ))}
          </StudioCard>
        </StudioSheet>

        <StudioSheet
          open={!!sheet}
          zIndex={1000001}
          title={sheet?.title}
          subtitle={sheet?.text}
          onClose={() => setSheet(null)}
          footer={sheet?.onConfirm ? <>
            <StudioButton onClick={() => setSheet(null)}>Retour</StudioButton>
            <StudioButton variant="danger" onClick={() => { const run = sheet.onConfirm; setSheet(null); run?.(); }}>{sheet.confirmLabel || 'Confirmer'}</StudioButton>
          </> : <StudioButton variant="primary" className="col-span-2" onClick={() => setSheet(null)}>Fermer</StudioButton>}
        />

      </div>
    </div>,
    document.body
  );
};

export default OrderTrackerModal;