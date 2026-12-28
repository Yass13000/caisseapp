// @ts-nocheck
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Bike, MapPin, CheckCircle2, RefreshCw, Send, Banknote, AlertTriangle, Clock, Compass,
  Phone, Printer, Layers, CheckSquare, Square, Coins, X, History, Navigation, Undo2, Check, Users, Delete,
  ChevronDown, ChevronRight
} from 'lucide-react';
import { supabase, RESTAURANT_ID, getActiveRestaurantId } from '@/lib/supabaseClient';
import { onSignal, sendSignal } from '@/lib/signals';
import { subscribeOrders } from '@/lib/ordersLive';
import { toast } from 'sonner';
import { scheduledMs } from '@/lib/orderGuards';
import { ORDER_TYPE_ID } from '@/lib/orderTypes';
import { LiveDeliveryMap, type MapDriverItem } from '@/components/LiveDeliveryMap';
import { CancelPaidOrderSheet } from '@/components/PaidOrderSheets';
import { cancelBlockReason, fetchOpenSession, totalOf, euros } from '@/lib/paidOrderCorrection';
import { requirePermission } from '@/components/PermissionGate';
import { logAction, getCurrentUser } from '@/lib/staff';

interface DriverProfile {
  id: string;
  customer_name: string | null;
  email: string | null;
  phone: string | null;
  role: string | null;
  is_driver: boolean;
  is_driver_online: boolean;
  latitude?: number | null;
  longitude?: number | null;
  heading?: number | null;
  speed?: number | null;
  location_updated_at?: string | null;
  cash_float?: number | null;
}

interface DeliveryOrder {
  id: string | number;
  order_number: string;
  total_price: number;
  total_amount?: number;
  status: string;
  delivery_status: 'pending' | 'assigned' | 'in_transit' | 'delivered' | 'failed' | 'cancelled' | null;
  driver_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  customer_address: string | null;
  customer_address_complement?: string | null;
  comment?: string | null;
  is_paid: boolean;
  payment_status?: string | null;
  payment_method: string | null;
  cash_amount?: number | null;
  created_at: string;
  scheduled_time?: string | null;
  global_prep_time?: number | null;
  additional_prep_time?: number | null;
  picked_up_at?: string | null;
  delivered_at?: string | null;
  is_settled?: boolean;
  settled_at?: string | null;
}

interface DriverShiftHistory {
  id: string;
  driver_id: string;
  started_at: string;
  ended_at: string | null;
  total_deliveries: number;
  total_cash_collected: number;
}

type PayKind = 'cash' | 'card' | 'split' | 'unpaid';

const DELIVERY_ORDER_TYPE_ID = ORDER_TYPE_ID.LIVRAISON;
// Colonnes strictement nécessaires (évite de télécharger order_details JSONB sur 36 h = -85 % de bande passante)
const DISPATCH_ORDER_COLUMNS = 'id, order_number, total_price, status, delivery_status, driver_id, customer_name, customer_phone, customer_address, customer_address_complement, comment, is_paid, payment_status, payment_method, cash_amount, created_at, scheduled_time, global_prep_time, additional_prep_time, picked_up_at, delivered_at, is_settled, settled_at, order_type_id';
const DRIVER_LOCATION_COLUMNS = 'driver_id, driver_name, latitude, longitude, heading, speed, updated_at';
// Commandes à assigner : on n'affiche que les 4 dernières heures
const DISPATCH_WINDOW_MS = 4 * 60 * 60 * 1000;
// Chargement : 36 h (comme l'application livreur) : précommandes du matin pour le soir, et courses
// livrées la veille pas encore soldées, toujours là au moment de la clôture
const LOOKBACK_MS = 36 * 60 * 60 * 1000;
// Précommande : proposée à l'assignation 90 min avant l'heure prévue
const SCHEDULED_LEAD_MS = 90 * 60 * 1000;
const GPS_FRESH_MS = 5 * 60 * 1000;

// ── OUTILS ──────────────────────────────────────────────────────────────────

const norm = (s: any) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const money = (n: number) => `${(Number(n) || 0).toFixed(2)} €`;
const orderTotal = (o: DeliveryOrder) => Number(o.total_price ?? o.total_amount ?? 0);
const orderNum = (o: DeliveryOrder) => o.order_number || String(o.id).slice(-4);

const extractZone = (address: string | null) => {
  if (!address) return null;
  const m = address.match(/\b([0-9]{5})\b/);
  return m ? m[1] : null;
};

const formatGpsAge = (updatedAt?: string | null, nowMs?: number) => {
  if (!updatedAt) return 'Hors ligne';
  const diffSec = Math.max(0, Math.floor(((nowMs || Date.now()) - new Date(updatedAt).getTime()) / 1000));
  if (diffSec < 45) return 'Direct';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} h`;
};

/** Position reçue il y a moins de 5 minutes */
const gpsFresh = (d: { latitude?: any; longitude?: any; location_updated_at?: string | null } | null | undefined, nowMs: number) =>
  !!d && d.latitude != null && d.longitude != null && !!d.location_updated_at
  && nowMs - new Date(d.location_updated_at).getTime() < GPS_FRESH_MS;

/** À montrer dans « à assigner » : commandée depuis moins de 4 h, ou prévue entre il y a 4 h et dans 90 min */
const inDispatchWindow = (o: DeliveryOrder, nowMs: number) => {
  if (new Date(o.created_at).getTime() >= nowMs - DISPATCH_WINDOW_MS) return true;
  const planned = scheduledMs(o.scheduled_time);
  return planned !== null && planned >= nowMs - DISPATCH_WINDOW_MS && planned <= nowMs + SCHEDULED_LEAD_MS;
};

const getTargetMs = (o: DeliveryOrder, defaultPrepTime: number) => scheduledMs(o.scheduled_time)
  ?? new Date(o.created_at).getTime() + (Number(o.global_prep_time ?? defaultPrepTime ?? 40) + Number(o.additional_prep_time ?? 0)) * 60000;

// Livraison : uniquement delivery_status (le statut de la commande ne sert pas ici)
// Annulée côté livraison, ou commande annulée en caisse (statut « Annulée »)
const isCancelled = (o: DeliveryOrder) =>
  o.delivery_status === 'cancelled' || norm((o as any).status).startsWith('annul');
// « Fermé » veut dire encaissée (souvent avant le départ) : seule la livraison confirmée compte comme livrée
const isDelivered = (o: DeliveryOrder) => o.delivery_status === 'delivered';
const isEnRoute = (o: DeliveryOrder) => !!o.driver_id && (o.delivery_status === 'in_transit' || o.delivery_status === 'assigned') && !isDelivered(o) && !isCancelled(o);

const getPayKind = (o: DeliveryOrder): PayKind => {
  if (!o.is_paid && o.payment_status !== 'paid') return 'unpaid';
  const m = norm(o.payment_method);
  if (m.includes('fractionn') || m.includes('mixte')) return 'split';
  if (m.includes('esp') || m.includes('cash') || m === 'counter') return 'cash';
  return 'card';
};

// Pour une commande non payée : mode d'encaissement proposé par défaut au livreur
const defaultUnpaidChoice = (o: DeliveryOrder): 'cash' | 'card' => {
  const m = norm(o.payment_method);
  return (m.includes('carte') || m.includes('card') || m.includes('cb')) ? 'card' : 'cash';
};

const PAY_BADGE: Record<PayKind, { label: string; cls: string }> = {
  unpaid: { label: 'Non payé', cls: 'bg-red-600 text-white' },
  cash: { label: 'ESP', cls: 'bg-amber-500 text-slate-950' },
  split: { label: 'MIXTE', cls: 'bg-amber-500/80 text-slate-950' },
  card: { label: 'CB', cls: 'bg-slate-700 text-slate-200' },
};

// Moyen annoncé par le client pour une commande non payée (null : rien de précisé)
const plannedUnpaid = (o: DeliveryOrder): 'CB' | 'ESP' | null => {
  const m = norm(o.payment_method);
  if (m.includes('carte') || m.includes('card') || /\bcb\b/.test(m)) return 'CB';
  if (m.includes('esp') || m.includes('cash')) return 'ESP';
  return null;
};

const PayBadge = ({ order }: { order: DeliveryOrder }) => {
  const kind = getPayKind(order);
  if (kind === 'unpaid') {
    // Non payée : à encaisser par le livreur, en gros, avec le moyen prévu
    const planned = plannedUnpaid(order);
    return (
      <span className="px-2 py-1 text-xs font-black uppercase leading-none bg-red-600 text-white whitespace-nowrap">
        {planned ? `À payer ${planned}` : 'Non payé'}
      </span>
    );
  }
  // Déjà payée (en ligne ou en caisse) : sticker vert, le livreur n'a rien à encaisser
  const b = PAY_BADGE[kind];
  return (
    <span title={`Payée · ${b.label}`} className="px-2 py-1 text-xs font-black uppercase leading-none bg-emerald-500 text-white whitespace-nowrap">
      Payé
    </span>
  );
};

const TimerBadge = React.memo(({ order, now, defaultPrepTime }: { order: DeliveryOrder; now: number; defaultPrepTime: number }) => {
  const targetMs = getTargetMs(order, defaultPrepTime);
  const diffMs = targetMs - now;
  const isLate = diffMs < 0;
  const mins = Math.floor(Math.abs(diffMs) / 60000);
  const targetStr = new Date(targetMs).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const cls = isLate ? 'bg-red-600 text-white' : mins < 8 ? 'bg-amber-500 text-slate-950' : 'bg-slate-950 text-emerald-400 border border-slate-700';

  return (
    <span className={`flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-black leading-none tabular-nums shrink-0 ${cls}`} title={`Prévu ${targetStr}`}>
      {isLate ? <AlertTriangle className="w-3 h-3" /> : <Clock className="w-3 h-3" />}
      {isLate ? `+${mins}'` : `${mins}'`}
      <span className="opacity-70 font-bold">{targetStr}</span>
    </span>
  );
});

const Empty = ({ icon: Icon, label }: { icon: any; label: string }) => (
  <div className="h-full min-h-[160px] flex flex-col items-center justify-center gap-2 text-slate-600">
    <Icon className="w-8 h-8" />
    <span className="text-[11px] font-black uppercase tracking-widest">{label}</span>
  </div>
);

// Zone de toucher portée à 44 px sans changer le dessin : surface invisible autour du bouton
const TOUCH = "relative after:content-[''] after:absolute";

const ColumnHeader = ({ cls, icon: Icon, label, count, children }: any) => (
  <div className="bg-[#161F30] px-3.5 h-12 border-b border-white/[0.08] flex items-center justify-between shrink-0 gap-2">
    <span className="text-xs font-black uppercase tracking-wider text-slate-100 flex items-center gap-2.5 min-w-0">
      <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${cls}`}>
        <Icon className="w-4 h-4" />
      </span>
      <span className="truncate">{label}</span>
      <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-slate-200 text-[11px] font-black tabular-nums">{count}</span>
    </span>
    {children}
  </div>
);

// ── COMPOSANT ───────────────────────────────────────────────────────────────

export const DeliveryDispatchModal: React.FC<{ searchQuery?: string }> = ({ searchQuery = '' }) => {
  const [subTab, setSubTab] = useState<'dispatch' | 'map' | 'settlement'>('dispatch');
  const [settlementView, setSettlementView] = useState<'pending' | 'history'>('pending');
  const [filterType, setFilterType] = useState<'all' | 'late' | 'cash' | 'failed'>('all');
  const [drivers, setDrivers] = useState<DriverProfile[]>([]);
  const [orders, setOrders] = useState<DeliveryOrder[]>([]);
  const [pastShifts, setPastShifts] = useState<DriverShiftHistory[]>([]);

  const [selectedDriverIdForSettlement, setSelectedDriverIdForSettlement] = useState<string | null>(null);
  const [activeDriverIdForMap, setActiveDriverIdForMap] = useState<string | null>(null);
  const [showOfflineMapDrivers, setShowOfflineMapDrivers] = useState<boolean>(false);
  const [driverForCashReload, setDriverForCashReload] = useState<DriverProfile | null>(null);
  // Sacoche : « Ajouter » de la monnaie, ou « Corriger » le total si le caissier s'est trompé
  const [reloadMode, setReloadMode] = useState<'add' | 'set'>('add');
  const [reloadInput, setReloadInput] = useState<string>('20');

  const [selectedOrderIdsForBatch, setSelectedOrderIdsForBatch] = useState<(string | number)[]>([]);
  const [showBatchAssignModal, setShowBatchAssignModal] = useState<boolean>(false);
  const [assigningOrderId, setAssigningOrderId] = useState<string | number | null>(null);
  const [confirmCancelIncidentId, setConfirmCancelIncidentId] = useState<string | number | null>(null);
  const [defaultPrepTime, setDefaultPrepTime] = useState<number>(40);
  const [restaurantCoords, setRestaurantCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [now, setNow] = useState<number>(Date.now());
  const [loading, setLoading] = useState<boolean>(true);
  // Lecture ratée : les listes précédentes restent à l'écran, avec « Réessayer »
  const [loadError, setLoadError] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  // Incident sur une commande déjà payée : annulation avec remboursement (même fenêtre que l'historique)
  const [cancelPaidTarget, setCancelPaidTarget] = useState<any>(null);
  const cancelBusyRef = useRef(false);
  const [showReceivedPad, setShowReceivedPad] = useState<boolean>(false);
  const [receivedCashStr, setReceivedCashStr] = useState<string>('');
  const [unpaidChoice, setUnpaidChoice] = useState<Record<string, 'cash' | 'card'>>({});
  const [isSettling, setIsSettling] = useState(false);
  const [confirmSettleDriver, setConfirmSettleDriver] = useState<DriverProfile | null>(null);
  const [confirmNoOpenSession, setConfirmNoOpenSession] = useState(false);
  const [settleError, setSettleError] = useState<string | null>(null);
  const settlingRef = useRef(false);
  const cashReloadingRef = useRef(false);
  const cachedOpenSessionRef = useRef<string | null | undefined>(undefined);
  const subTabRef = useRef(subTab);
  subTabRef.current = subTab;

  // Cache d'adresses réelles des livreurs (géocodage inverse : lat,lng -> rue)
  const [driverAddresses, setDriverAddresses] = useState<Record<string, string>>({});
  const reverseGeoCacheRef = useRef<Record<string, string>>({});
  const reverseGeoLastFetchRef = useRef<Record<string, number>>({});

  const activeRestoId = useMemo(() => {
    const raw = (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null)
      || localStorage.getItem('pos_restaurant_id')
      || localStorage.getItem('admin_override_restaurant_id')
      || RESTAURANT_ID;
    return raw && raw !== 'undefined' && raw !== 'null' ? String(raw).trim() : RESTAURANT_ID;
  }, []);

  // Horloge toutes les 15 s (aucune seconde n'est affichée : 15x moins de re-rendus React)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  // Géocodage inverse : coordonnées GPS -> nom de rue (uniquement sur l'onglet Carte,
  // et seulement pour les livreurs en ligne ou le livreur sélectionné)
  useEffect(() => {
    if (subTab !== 'map') return;
    let isMounted = true;

    const resolveDriverStreets = async () => {
      for (const d of drivers) {
        if (!d.is_driver_online && String(d.id) !== String(activeDriverIdForMap)) continue;
        if (d.latitude === null || d.latitude === undefined || d.longitude === null || d.longitude === undefined) continue;
        const coordKey = `${Number(d.latitude).toFixed(4)},${Number(d.longitude).toFixed(4)}`;

        if (reverseGeoCacheRef.current[coordKey]) {
          setDriverAddresses(prev => prev[d.id] === reverseGeoCacheRef.current[coordKey]
            ? prev
            : { ...prev, [d.id]: reverseGeoCacheRef.current[coordKey] });
          continue;
        }

        // Throttle 30 s par livreur (évite de solliciter IGN à chaque Broadcast 10 s)
        const lastFetch = reverseGeoLastFetchRef.current[d.id] || 0;
        if (Date.now() - lastFetch < 30000) continue;
        reverseGeoLastFetchRef.current[d.id] = Date.now();

        try {
          const res = await fetch(`https://data.geopf.fr/geocodage/reverse?lon=${d.longitude}&lat=${d.latitude}`);
          if (res.ok) {
            const data = await res.json();
            const feat = data?.features?.[0]?.properties;
            if (feat) {
              const streetLabel = feat.name
                ? `${feat.name}${feat.postcode ? ` (${feat.postcode})` : ''}`
                : feat.label || 'En déplacement';
              reverseGeoCacheRef.current[coordKey] = streetLabel;
              if (isMounted) setDriverAddresses(prev => ({ ...prev, [d.id]: streetLabel }));
            }
          }
        } catch {}
      }
    };

    resolveDriverStreets();
    return () => { isMounted = false; };
  }, [drivers, subTab, activeDriverIdForMap]);

  // Fusion profiles + driver_locations
  const mergeDriversAndLocations = useCallback((profilesList: any[], locationsList: any[]): DriverProfile[] => {
    const map = new Map<string, DriverProfile>();

    (profilesList || []).forEach((p: any) => {
      if (!p?.id) return;
      const roleLower = String(p.role || '').toLowerCase().trim();
      const activeDriver = p.is_driver === true || roleLower === 'driver' || roleLower === 'livreur';
      map.set(String(p.id), {
        id: String(p.id),
        customer_name: p.customer_name || p.email || 'Livreur',
        email: p.email || null,
        phone: p.phone || null,
        role: p.role || 'driver',
        is_driver: activeDriver,
        is_driver_online: activeDriver && p.is_driver_online === true,
        latitude: p.latitude ?? null,
        longitude: p.longitude ?? null,
        heading: p.heading ?? null,
        speed: p.speed ?? null,
        location_updated_at: p.location_updated_at ?? null,
        cash_float: Number(p.cash_float || 0)
      });
    });

    (locationsList || []).forEach((loc: any) => {
      const dId = loc?.driver_id ? String(loc.driver_id) : null;
      if (!dId) return;

      const lat = loc.latitude !== null && loc.latitude !== undefined ? Number(loc.latitude) : null;
      const lng = loc.longitude !== null && loc.longitude !== undefined ? Number(loc.longitude) : null;
      const validCoords = lat !== null && lng !== null && !isNaN(lat) && !isNaN(lng);

      // Sécurité : une position GPS n'est prise en compte que pour un livreur connu (profil livreur du restaurant).
      // Le statut "en ligne" vient UNIQUEMENT du profil, jamais d'un signal GPS.
      if (map.has(dId)) {
        const existing = map.get(dId)!;
        // Protection anti-retour arrière : ne jamais écraser un Broadcast récent par un snapshot DB plus ancien
        const existingTs = existing.location_updated_at ? new Date(existing.location_updated_at).getTime() : 0;
        const incomingTs = loc.updated_at ? new Date(loc.updated_at).getTime() : 0;
        if (existingTs > 0 && incomingTs > 0 && incomingTs < existingTs) {
          return;
        }
        map.set(dId, {
          ...existing,
          customer_name: existing.customer_name || loc.driver_name || 'Livreur',
          latitude: validCoords ? lat : existing.latitude,
          longitude: validCoords ? lng : existing.longitude,
          heading: loc.heading !== null && loc.heading !== undefined ? Number(loc.heading) : existing.heading,
          speed: loc.speed !== null && loc.speed !== undefined ? Number(loc.speed) : existing.speed,
          location_updated_at: loc.updated_at || existing.location_updated_at
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.is_driver_online !== b.is_driver_online) return a.is_driver_online ? -1 : 1;
      return String(a.customer_name || '').localeCompare(String(b.customer_name || ''));
    });
  }, []);

  // ── CHARGEMENT ──
  const loadInitialData = useCallback(async () => {
    if (!activeRestoId) return;
    setRefreshing(true);
    try {
      // Journée commerciale (bascule à 05h00, comme la numérotation des commandes) :
      // les clôtures de 22h-23h59 restent visibles et réimprimables après minuit.
      const businessDayStart = new Date();
      if (businessDayStart.getHours() < 5) {
        businessDayStart.setDate(businessDayStart.getDate() - 1);
      }
      businessDayStart.setHours(5, 0, 0, 0);
      const cutoffIso = new Date(Date.now() - LOOKBACK_MS).toISOString();

      const [pRes, lRes, rRes, oRes, shiftRes] = await Promise.all([
        supabase
          .from('profiles')
          .select('id, customer_name, email, phone, role, is_driver, is_driver_online, cash_float')
          .eq('restaurant_id', activeRestoId)
          .or('is_driver.eq.true,role.eq.driver,role.eq.livreur'),
        supabase
          .from('driver_locations')
          .select(DRIVER_LOCATION_COLUMNS)
          .eq('restaurant_id', activeRestoId),
        supabase
          .from('restaurants')
          .select('prep_time_delivery, latitude, longitude, address')
          .eq('id', activeRestoId)
          .maybeSingle(),
        supabase
          .from('orders')
          .select(DISPATCH_ORDER_COLUMNS)
          .eq('restaurant_id', activeRestoId)
          .eq('order_type_id', DELIVERY_ORDER_TYPE_ID)
          // Les annulées restent chargées : une course livrée puis annulée doit rester dans la sacoche
          // du livreur. Elles sont écartées des listes « à assigner » / « en route » via isCancelled.
          .gte('created_at', cutoffIso)
          .order('created_at', { ascending: false }),
        supabase
          .from('driver_shifts')
          .select('id, driver_id, started_at, ended_at, total_deliveries, total_cash_collected')
          .eq('restaurant_id', activeRestoId)
          .eq('is_active', false)
          .gte('ended_at', businessDayStart.toISOString())
          .order('ended_at', { ascending: false })
      ]);

      // Livreurs ou commandes non lus : rien n'est vidé (sinon « Rien à assigner » alors que des courses attendent)
      if (pRes.error || oRes.error) {
        console.error('Erreur chargement Dispatch :', pRes.error || oRes.error);
        setLoadError(true);
        return;
      }
      setLoadError(false);

      if (rRes.data?.prep_time_delivery) {
        setDefaultPrepTime(Number(rRes.data.prep_time_delivery));
      }
      if (rRes.data) {
        const rLat = rRes.data.latitude != null ? parseFloat(String(rRes.data.latitude)) : NaN;
        const rLng = rRes.data.longitude != null ? parseFloat(String(rRes.data.longitude)) : NaN;
        if (!isNaN(rLat) && !isNaN(rLng)) {
          setRestaurantCoords({ lat: rLat, lng: rLng });
        }
      }

      const loadedOrders = (oRes.data as DeliveryOrder[]) || [];
      let allProfiles = [...(pRes.data || [])];

      // Inclure aussi les livreurs désactivés/retirés qui ont encore des courses en route ou non soldées
      const knownDriverIds = new Set(allProfiles.map((p: any) => String(p.id)));
      const orphanDriverIds = [...new Set(
        loadedOrders
          .filter(o => o.driver_id && (isEnRoute(o) || (isDelivered(o) && !o.is_settled)))
          .map(o => String(o.driver_id))
      )].filter(id => !knownDriverIds.has(id));

      if (orphanDriverIds.length > 0) {
        const { data: orphanProfiles } = await supabase
          .from('profiles')
          .select('id, customer_name, email, phone, role, is_driver, is_driver_online, cash_float')
          .eq('restaurant_id', activeRestoId)
          .in('id', orphanDriverIds);
        const foundIds = new Set((orphanProfiles || []).map((p: any) => String(p.id)));
        allProfiles = [
          ...allProfiles,
          ...(orphanProfiles || []),
          ...orphanDriverIds
            .filter(id => !foundIds.has(id))
            .map(id => ({ id, customer_name: 'Ancien livreur', email: null, phone: null, role: 'client', is_driver: false, is_driver_online: false, cash_float: 0 })),
        ];
      }

      setDrivers(mergeDriversAndLocations(allProfiles, lRes.data || []));
      setOrders(loadedOrders);
      if (!shiftRes.error) setPastShifts((shiftRes.data as DriverShiftHistory[]) || []);
    } catch (err) {
      console.error('Erreur chargement Dispatch :', err);
      setLoadError(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [activeRestoId, mergeDriversAndLocations]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // Rechargement léger uniquement de l'historique des clôtures du jour (1 seule petite requête)
  const refreshPastShifts = useCallback(async () => {
    if (!activeRestoId) return;
    const businessDayStart = new Date();
    if (businessDayStart.getHours() < 5) businessDayStart.setDate(businessDayStart.getDate() - 1);
    businessDayStart.setHours(5, 0, 0, 0);
    const { data } = await supabase
      .from('driver_shifts')
      .select('id, driver_id, started_at, ended_at, total_deliveries, total_cash_collected')
      .eq('restaurant_id', activeRestoId)
      .eq('is_active', false)
      .gte('ended_at', businessDayStart.toISOString())
      .order('ended_at', { ascending: false });
    if (Array.isArray(data)) setPastShifts(data as DriverShiftHistory[]);
  }, [activeRestoId]);

  const refreshDriversRef = useRef<() => Promise<void>>(async () => {});

  // Positions GPS et statuts livreurs : temps réel + signal broadcast instantané ;
  // filet de sécurité toutes les 2 min seulement (et jamais quand l'onglet est caché).
  useEffect(() => {
    if (!activeRestoId) return;
    const refreshDrivers = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      // Inutile de relire le GPS sur l'onglet « Caisse livreurs »
      if (subTabRef.current !== 'settlement') {
        const { data } = await supabase
          .from('driver_locations')
          .select(DRIVER_LOCATION_COLUMNS)
          .eq('restaurant_id', activeRestoId);

        if (data && data.length > 0) {
          setDrivers(prev => mergeDriversAndLocations(prev, data));
        }
      }

      // Statut en ligne, sacoche et nouveaux livreurs ajoutés dans l'Admin :
      const { data: profs } = await supabase
        .from('profiles')
        .select('id, customer_name, email, phone, role, is_driver, is_driver_online, cash_float')
        .eq('restaurant_id', activeRestoId)
        .or('is_driver.eq.true,role.eq.driver,role.eq.livreur');
      if (Array.isArray(profs)) {
        const byId = new Map(profs.map((r: any) => [String(r.id), r]));
        setDrivers(list => {
          const existingIds = new Set(list.map(d => d.id));
          const updated = list.map(d => {
            const r: any = byId.get(d.id);
            return r ? {
              ...d,
              customer_name: r.customer_name || d.customer_name,
              phone: r.phone || d.phone,
              is_driver: true,
              is_driver_online: r.is_driver_online === true,
              cash_float: Number(r.cash_float ?? d.cash_float ?? 0),
            } : { ...d, is_driver: false, is_driver_online: false };
          });
          const added: DriverProfile[] = profs
            .filter((r: any) => r?.id && !existingIds.has(String(r.id)))
            .map((r: any) => ({
              id: String(r.id),
              customer_name: r.customer_name || r.email || 'Livreur',
              email: r.email || null,
              phone: r.phone || null,
              role: r.role || 'driver',
              is_driver: true,
              is_driver_online: r.is_driver_online === true,
              latitude: null,
              longitude: null,
              heading: null,
              speed: null,
              location_updated_at: null,
              cash_float: Number(r.cash_float || 0),
            }));
          return [...updated, ...added].sort((a, b) => {
            if (a.is_driver_online !== b.is_driver_online) return a.is_driver_online ? -1 : 1;
            return String(a.customer_name || '').localeCompare(String(b.customer_name || ''));
          });
        });
      }
    };
    refreshDriversRef.current = refreshDrivers;
    const poll = setInterval(refreshDrivers, 120000);
    // Un livreur ou une sacoche a changé ailleurs (autre caisse, appli livreur) : relu tout de suite
    let signalTimer: ReturnType<typeof setTimeout> | null = null;
    const stopSignal = onSignal((kind) => {
      if (kind !== 'livreurs' || signalTimer) return;
      signalTimer = setTimeout(() => { signalTimer = null; void refreshDrivers(); }, 800);
    });

    return () => { clearInterval(poll); if (signalTimer) clearTimeout(signalTimer); stopSignal(); };
  }, [activeRestoId, mergeDriversAndLocations]);

  // ── TEMPS RÉEL ──
  useEffect(() => {
    if (!activeRestoId) return;

    const channel = supabase.channel(`dispatch_realtime_${activeRestoId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'driver_locations',
        filter: `restaurant_id=eq.${activeRestoId}`
      }, (payload) => {
        if (payload.eventType === 'DELETE' || !payload.new || !(payload.new as any).driver_id) return;
        setDrivers(prev => mergeDriversAndLocations(prev, [payload.new]));
      })
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'profiles',
        filter: `restaurant_id=eq.${activeRestoId}`
      }, (payload) => {
        const r = payload.new as any;
        if (!r?.id) return;
        setDrivers(list => list.map(d => d.id === String(r.id) ? {
          ...d,
          customer_name: r.customer_name || d.customer_name,
          phone: r.phone || d.phone,
          // Livreur retiré ou remis dans l'Admin : pris en compte tout de suite
          is_driver: r.is_driver === undefined && r.role === undefined
            ? d.is_driver
            : r.is_driver === true || ['driver', 'livreur'].includes(String(r.role || '').toLowerCase().trim()),
          is_driver_online: r.is_driver_online === true,
          cash_float: Number(r.cash_float ?? d.cash_float ?? 0)
        } : d));
      })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'driver_shifts',
        filter: `restaurant_id=eq.${activeRestoId}`
      }, () => {
        void refreshPastShifts();
        void refreshDriversRef.current();
      })
      .subscribe();

    // Diffusion GPS temps réel (Supabase Broadcast : 0 écriture Postgres, fluide toutes les 10 s)
    const liveGpsChannel = supabase
      .channel(`driver_live_gps_${activeRestoId}`, {
        config: { broadcast: { self: false } }
      })
      .on('broadcast', { event: 'location' }, ({ payload }) => {
        const loc = payload as any;
        if (!loc || !loc.driver_id) return;
        const lat = Number(loc.latitude);
        const lng = Number(loc.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return;
        setDrivers(prev => mergeDriversAndLocations(prev, [loc]));
      })
      .subscribe();

    // Commandes : abonnement partagé de l'appareil (diffusion ou direct)
    const stopLive = subscribeOrders(activeRestoId, (payload) => {
      if (payload.eventType === 'RESYNC') { loadInitialData(); return; }
        const newOrder = payload.new as any;
        const oldOrder = payload.old as any;

        if (payload.eventType === 'INSERT') {
          if (newOrder.order_type_id === DELIVERY_ORDER_TYPE_ID) {
            const ageMs = Date.now() - new Date(newOrder.created_at).getTime();
            if (ageMs <= LOOKBACK_MS) {
              setOrders(prev => [newOrder, ...prev.filter(o => String(o.id) !== String(newOrder.id))]);
            }
          }
        } else if (payload.eventType === 'UPDATE') {
          if (newOrder.order_type_id === DELIVERY_ORDER_TYPE_ID) {
            setOrders(prev => {
              const prevOrder = prev.find(o => String(o.id) === String(newOrder.id));
              if (newOrder.delivery_status === 'failed' && prevOrder?.delivery_status !== 'failed') {
                const detail = newOrder.comment ? ` — ${newOrder.comment}` : '';
                toast.error(`Incident livraison #${orderNum(newOrder)}${detail}`, { duration: 8000 });
              }
              if (prevOrder) {
                return prev.map(o => String(o.id) === String(newOrder.id) ? { ...o, ...newOrder } : o);
              }
              const ageMs = Date.now() - new Date(newOrder.created_at).getTime();
              return ageMs <= LOOKBACK_MS ? [newOrder, ...prev] : prev;
            });
          } else {
            setOrders(prev => prev.filter(o => String(o.id) !== String(newOrder.id)));
          }
        } else if (payload.eventType === 'DELETE') {
          setOrders(prev => prev.filter(o => String(o.id) !== String(oldOrder.id)));
        }
      });

    return () => {
      stopLive();
      supabase.removeChannel(channel);
      supabase.removeChannel(liveGpsChannel);
    };
  }, [activeRestoId, loadInitialData, mergeDriversAndLocations]);

  // ── DONNÉES DÉRIVÉES ──
  const isLate = useCallback((o: DeliveryOrder) => !isDelivered(o) && getTargetMs(o, defaultPrepTime) < now, [defaultPrepTime, now]);

  const matchesFilters = useCallback((o: DeliveryOrder) => {
    if (searchQuery.trim()) {
      const q = norm(searchQuery.trim());
      const hay = norm(`${o.order_number || o.id} ${o.customer_name || ''} ${o.customer_address || ''} ${o.customer_address_complement || ''} ${o.customer_phone || ''}`);
      if (!hay.includes(q)) return false;
    }
    if (filterType === 'late') return isLate(o);
    if (filterType === 'cash') return getPayKind(o) !== 'card';
    if (filterType === 'failed') return o.delivery_status === 'failed';
    return true;
  }, [searchQuery, filterType, isLate]);

  // À assigner : fenêtre de 4 h, triées par urgence (incidents d'abord)
  const unassignedOrders = useMemo(() => {
    return orders
      .filter(o =>
        inDispatchWindow(o, now) &&
        (!o.driver_id || o.delivery_status === 'pending' || o.delivery_status === 'failed') &&
        !isDelivered(o) &&
        !isCancelled(o) &&
        matchesFilters(o)
      )
      .sort((a, b) => {
        const fa = a.delivery_status === 'failed' ? 0 : 1;
        const fb = b.delivery_status === 'failed' ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return getTargetMs(a, defaultPrepTime) - getTargetMs(b, defaultPrepTime);
      });
  }, [orders, now, matchesFilters, defaultPrepTime]);

  // Purge automatique de la sélection tournée si une commande a été annulée ou assignée ailleurs
  useEffect(() => {
    const valid = new Set(unassignedOrders.map(o => String(o.id)));
    setSelectedOrderIdsForBatch(prev => {
      const next = prev.filter(id => valid.has(String(id)));
      return next.length === prev.length ? prev : next;
    });
  }, [unassignedOrders]);

  const enRouteAll = useMemo(() => orders.filter(isEnRoute), [orders]);
  const enRouteFiltered = useMemo(() => enRouteAll.filter(matchesFilters), [enRouteAll, matchesFilters]);

  const driverLoad = useMemo(() => {
    const m: Record<string, number> = {};
    enRouteAll.forEach(o => { m[String(o.driver_id)] = (m[String(o.driver_id)] || 0) + 1; });
    return m;
  }, [enRouteAll]);

  // Tournées en cours, groupées par livreur
  const tours = useMemo(() => {
    const groups: Record<string, DeliveryOrder[]> = {};
    enRouteFiltered.forEach(o => {
      const k = String(o.driver_id);
      (groups[k] = groups[k] || []).push(o);
    });
    return Object.entries(groups)
      .map(([driverId, list]) => ({
        driverId,
        driver: drivers.find(d => String(d.id) === driverId) || null,
        orders: list.sort((a, b) => getTargetMs(a, defaultPrepTime) - getTargetMs(b, defaultPrepTime))
      }))
      .sort((a, b) => getTargetMs(a.orders[0], defaultPrepTime) - getTargetMs(b.orders[0], defaultPrepTime));
  }, [enRouteFiltered, drivers, defaultPrepTime]);

  // Assignation : UNIQUEMENT les livreurs actifs et en ligne, les plus libres d'abord
  const driversForPicker = useMemo(() => drivers
    .filter(d => d.is_driver && d.is_driver_online)
    .sort((a, b) => (driverLoad[a.id] || 0) - (driverLoad[b.id] || 0)), [drivers, driverLoad]);

  const onlineDrivers = useMemo(() => drivers.filter(d => d.is_driver_online), [drivers]);
  const freeDriversCount = useMemo(() => onlineDrivers.filter(d => !driverLoad[d.id]).length, [onlineDrivers, driverLoad]);
  const incidentCount = useMemo(() => orders.filter(o =>
    inDispatchWindow(o, now) && !isCancelled(o) && !isDelivered(o) && o.delivery_status === 'failed'
  ).length, [orders, now]);
  const lateCount = useMemo(() => {
    const seen = new Set<string>();
    return [...orders.filter(o => !o.driver_id || o.delivery_status === 'pending' || o.delivery_status === 'failed'), ...enRouteAll]
      .filter(o => {
        const k = String(o.id);
        if (seen.has(k)) return false;
        seen.add(k);
        return inDispatchWindow(o, now) && !isCancelled(o) && isLate(o);
      }).length;
  }, [orders, enRouteAll, now, isLate]);

  // Tournée d'un livreur pour la carte
  const getDriverOverview = useCallback((driverId: string) => {
    const dOrders = orders
      .filter(o => String(o.driver_id) === String(driverId) && (isEnRoute(o) || (isDelivered(o) && !o.is_settled)))
      .sort((a, b) => getTargetMs(a, defaultPrepTime) - getTargetMs(b, defaultPrepTime));

    const inTransit = dOrders.filter(isEnRoute);
    const delivered = dOrders.filter(isDelivered);

    return {
      currentOrder: inTransit[0] || null,
      inTransitOrders: inTransit,
      deliveredOrders: delivered,
      inTransitCount: inTransit.length,
      deliveredCount: delivered.length,
      totalCount: inTransit.length + delivered.length,
      currentStepNumber: delivered.length + (inTransit.length > 0 ? 1 : 0),
      isReturning: inTransit.length === 0 && delivered.length > 0
    };
  }, [orders, defaultPrepTime]);

  // Caisse livreur : ce qu'il doit remettre (espèces encaissées + sacoche de monnaie)
  const getFinancials = useCallback((driverId: string) => {
    const driver = drivers.find(d => String(d.id) === String(driverId));
    const mine = orders.filter(o => String(o.driver_id) === String(driverId));
    const inTransitCount = mine.filter(isEnRoute).length;
    // Payée puis annulée et remboursée à la caisse : plus rien à encaisser ni à remettre
    const delivered = mine.filter(o => isDelivered(o) && !o.is_settled && (o as any).payment_status !== 'refunded');

    let cash = 0;
    let card = 0;
    const unpaid: DeliveryOrder[] = [];

    delivered.forEach(o => {
      const total = orderTotal(o);
      const kind = getPayKind(o);
      let cashPart = 0;
      if (kind === 'cash') cashPart = total;
      else if (kind === 'split') cashPart = Math.min(total, Math.max(0, Number(o.cash_amount || 0)));
      else if (kind === 'unpaid') {
        unpaid.push(o);
        cashPart = (unpaidChoice[String(o.id)] ?? defaultUnpaidChoice(o)) === 'cash' ? total : 0;
      }
      cash += cashPart;
      card += total - cashPart;
    });

    const floatVal = Number(driver?.cash_float || 0);
    const r2 = (n: number) => Math.round(n * 100) / 100;

    return {
      count: delivered.length,
      inTransitCount,
      cash: r2(cash),
      card: r2(card),
      total: r2(cash + card),
      float: r2(floatVal),
      due: r2(cash + floatVal),
      delivered,
      unpaid
    };
  }, [drivers, orders, unpaidChoice]);

  const settlementDrivers = useMemo(() => drivers.filter(d => {
    const f = getFinancials(d.id);
    return d.is_driver_online || f.due > 0 || f.count > 0;
  }), [drivers, getFinancials]);

  const selectedDriverForSettlement = useMemo(
    () => drivers.find(d => String(d.id) === String(selectedDriverIdForSettlement)) || null,
    [drivers, selectedDriverIdForSettlement]
  );

  // ── ACTIONS ──
  const patchOrders = (ids: (string | number)[], patch: Partial<DeliveryOrder>) => {
    const set = new Set(ids.map(String));
    setOrders(prev => prev.map(o => set.has(String(o.id)) ? { ...o, ...patch } : o));
  };

  // Mise à jour optimiste + retour arrière si la base refuse
  // guard : conditions sur l'état en base ; si la course a changé entre-temps (livreur), rien n'est écrasé
  const updateOrdersSafely = async (ids: (string | number)[], patch: Partial<DeliveryOrder>, okMsg: string, guard?: (q: any) => any) => {
    const set = new Set(ids.map(String));
    const backup = orders.filter(o => set.has(String(o.id)));
    patchOrders(ids, patch);
    const base = supabase.from('orders').update(patch).in('id', ids);
    const { data: done, error } = await (guard ? guard(base) : base).select('id, driver_id, delivery_status');
    if (error) {
      setOrders(prev => prev.map(o => backup.find(b => String(b.id) === String(o.id)) || o));
      toast.error('Échec, réessayez', { duration: 4000 });
      return false;
    }
    if (guard && (done || []).length < ids.length) {
      toast.error('Course modifiée entre-temps', { duration: 4000 });
      loadInitialData();
      return false;
    }
    toast.success(okMsg);
    return true;
  };

  const handleAssign = async (ids: (string | number)[], driverId: string) => {
    if (ids.length === 0) return;
    setAssigningOrderId(null);
    setShowBatchAssignModal(false);
    const name = drivers.find(d => d.id === driverId)?.customer_name || 'Livreur';

    // 1. Vérification en direct : le livreur est-il toujours en ligne, dans ce restaurant ?
    const { data: live, error: liveErr } = await supabase
      .from('profiles')
      .select('id, is_driver_online')
      .eq('id', driverId)
      .eq('restaurant_id', activeRestoId)
      .maybeSingle();
    if (liveErr || live?.is_driver_online !== true) {
      setDrivers(prev => prev.map(d => d.id === driverId ? { ...d, is_driver_online: false } : d));
      toast.error(`${name} n'est pas en ligne`, { duration: 4000 });
      return;
    }

    // 2. Assignation : seulement les commandes encore libres (pas de vol de course)
    const idSet = new Set(ids.map(String));
    const backup = orders.filter(o => idSet.has(String(o.id)));
    // Le statut de la commande n'est remis « En cours » que s'il portait un ancien statut d'échec :
    // une commande payée et fermée, ou prête, garde son statut quand son incident est réassigné
    const failedIds = backup
      .filter(b => norm(b.status).includes('echec'))
      .map(b => b.id);
    const allFailed = failedIds.length > 0 && failedIds.length === backup.length;
    const patch: Partial<DeliveryOrder> = {
      driver_id: driverId,
      delivery_status: 'in_transit',
      picked_up_at: new Date().toISOString(),
      ...(allFailed ? { status: 'En cours' } : {}),
    };
    patchOrders(ids, patch);
    if (!allFailed && failedIds.length > 0) {
      patchOrders(failedIds, { status: 'En cours' });
    }

    const { data: updated, error } = await supabase
      .from('orders')
      .update(patch)
      .in('id', ids)
      .eq('restaurant_id', activeRestoId)
      // Annulée entre-temps (autre caisse, livraison annulée) : elle ne repart pas
      .neq('status', 'Annulée')
      .or('and(driver_id.is.null,delivery_status.is.null),and(driver_id.is.null,delivery_status.neq.cancelled),delivery_status.eq.pending,delivery_status.eq.failed')
      // Les colonnes du filtre .or() doivent figurer dans le select, sinon Supabase
      // répond 400 « column orders.driver_id does not exist » sur un update
      .select('id, driver_id, delivery_status');

    const okIds = new Set((updated || []).map((r: any) => String(r.id)));
    const failed = error ? backup : backup.filter(b => !okIds.has(String(b.id)));
    if (failed.length > 0) {
      setOrders(prev => prev.map(o => failed.find(b => String(b.id) === String(o.id)) || o));
    }

    // Si lot mixte contenant des incidents réassignés avec succès, remettre leur statut principal à 'En cours'
    if (!error && !allFailed && failedIds.length > 0) {
      const okFailedIds = failedIds.filter(id => okIds.has(String(id)));
      if (okFailedIds.length > 0) {
        await supabase.from('orders').update({ status: 'En cours' }).in('id', okFailedIds).eq('restaurant_id', activeRestoId).neq('status', 'Annulée');
      }
    }

    if (error) {
      toast.error(/hors ligne/i.test(error.message || '') ? `${name} n'est pas en ligne` : 'Échec, réessayez', { duration: 4000 });
      return;
    }
    if (failed.length > 0) {
      toast.error(`${failed.length} commande(s) déjà prise(s) ou annulée(s)`, { duration: 4000 });
      loadInitialData();
    }
    if (okIds.size > 0) {
      toast.success(okIds.size > 1 ? `Tournée ${okIds.size} → ${name}` : `→ ${name}`);
      setSelectedOrderIdsForBatch(prev => prev.filter(id => !okIds.has(String(id))));
    }
  };

  const handleUnassign = (o: DeliveryOrder) =>
    updateOrdersSafely([o.id], { driver_id: null, delivery_status: 'pending', picked_up_at: null }, `#${orderNum(o)} remise en attente`,
      // Seulement si elle est toujours en cours chez ce livreur (pas livrée à l'instant)
      q => q.eq('driver_id', o.driver_id).in('delivery_status', ['assigned', 'in_transit']));

  const handleMarkDelivered = (o: DeliveryOrder) =>
    updateOrdersSafely([o.id], { delivery_status: 'delivered', delivered_at: new Date().toISOString() }, `#${orderNum(o)} livrée`,
      // Seulement si elle est toujours en cours chez ce livreur (pas déjà livrée, signalée ou retirée)
      q => q.eq('driver_id', o.driver_id).in('delivery_status', ['assigned', 'in_transit']));

  const handleCancelIncident = async (o: DeliveryOrder) => {
    setConfirmCancelIncidentId(null);
    if (cancelBusyRef.current) return;
    cancelBusyRef.current = true;
    try {
      if (!(await requirePermission('annuler'))) return;
      // Toujours l'état à jour : la commande a pu être encaissée ou annulée depuis l'affichage
      const { data: fresh, error: readErr } = await supabase
        .from('orders')
        .select('id, order_number, total_price, status, delivery_status, is_paid, payment_status, payment_method, cash_amount, session_id')
        .eq('id', o.id)
        .eq('restaurant_id', activeRestoId)
        .maybeSingle();
      if (readErr || !fresh) { toast.error('Lecture impossible, réessayez', { duration: 4000 }); return; }
      if (fresh.delivery_status !== 'failed' || isCancelled(fresh as any)) {
        toast.error('Course modifiée entre-temps', { duration: 4000 });
        loadInitialData();
        return;
      }

      // Commande déjà payée : jamais « Annulée » sans remboursement. Même voie que l'historique
      // (motif, remboursement, points fidélité, trace), et seulement dans la session de caisse ouverte.
      if (fresh.is_paid === true || fresh.payment_status === 'paid') {
        const session = await fetchOpenSession(activeRestoId);
        if (session === undefined) { toast.error('Connexion impossible, réessayez', { duration: 4000 }); return; }
        const block = fresh.is_paid === true ? cancelBlockReason(fresh, session) : 'Paiement à vérifier';
        if (block) {
          toast.error(`#${orderNum(o)} payée · ${block}`, { duration: 8000 });
          return;
        }
        setCancelPaidTarget({ ...o, ...fresh });
        return;
      }

      const ok = await updateOrdersSafely(
        [o.id],
        { status: 'Annulée', delivery_status: 'cancelled' },
        `#${orderNum(o)} annulée`,
        q => q.eq('delivery_status', 'failed').not('is_paid', 'is', true)
      );
      if (ok) logAction('annulation', { orderId: o.id, details: { numero: o.order_number || null, total: orderTotal(o), incident_livraison: true } });
    } finally {
      cancelBusyRef.current = false;
    }
  };

  /** Incident sur une commande payée, annulé avec remboursement (fonction pos_cancel_paid_order). */
  const handlePaidIncidentCancelled = (o: any, refund: any, reason: string) => {
    setCancelPaidTarget(null);
    patchOrders([o.id], { status: 'Annulée', is_paid: false, payment_status: 'refunded' });
    const back = totalOf(refund);
    toast.success(back > 0 ? `#${orderNum(o)} annulée · rendre ${euros(back)}` : `#${orderNum(o)} annulée`, { duration: 8000 });
    // Espèces à rendre : tiroir ouvert, comme pour une annulation depuis l'historique
    if (refund.cash > 0) {
      try {
        const api = (window as any).electronAPI;
        if (api?.openDrawer) {
          const printerName = (api.getSetting ? api.getSetting('imprimante_caisse', undefined) : localStorage.getItem('imprimante_caisse')) || undefined;
          Promise.resolve(api.openDrawer(printerName)).catch(() => {});
        }
      } catch { /* le tiroir s'ouvre aussi par son bouton */ }
    }
    logAction('annulation', { orderId: o.id, sessionId: o.session_id, details: {
      numero: o.order_number || null, total: o.total_price ?? null, payee: true, motif: reason, incident_livraison: true,
      rendu_especes: refund.cash / 100, rendu_cb: refund.card / 100, rendu_tr: refund.tr / 100,
    } });
  };

  const toggleBatch = (id: string | number) =>
    setSelectedOrderIdsForBatch(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  // Toucher un code postal : sélectionne toutes les commandes de la zone
  const toggleZone = (zone: string) => {
    const zoneIds = unassignedOrders.filter(o => extractZone(o.customer_address) === zone).map(o => o.id);
    const allSelected = zoneIds.every(id => selectedOrderIdsForBatch.includes(id));
    setSelectedOrderIdsForBatch(prev => allSelected
      ? prev.filter(id => !zoneIds.includes(id))
      : [...prev, ...zoneIds.filter(id => !prev.includes(id))]);
  };

  const openCashReload = (driver: DriverProfile) => {
    setReloadMode('add');
    setReloadInput('');
    setDriverForCashReload(driver);
  };

  /** Montant tapé au pavé : « 12,5 » → 12.5 (NaN si vide) */
  const reloadValue = Math.round((parseFloat(reloadInput.replace(',', '.')) || 0) * 100) / 100;
  const pressReloadKey = (key: string) => {
    setReloadInput(prev => {
      if (key === 'del') return prev.slice(0, -1);
      if (key === ',') return prev.includes(',') ? prev : (prev || '0') + ',';
      const next = prev === '0' ? key : prev + key;
      const [whole, dec = ''] = next.split(',');
      if (whole.length > 4 || dec.length > 2) return prev;
      return next;
    });
  };

  /** Argent reçu du livreur, tapé au pavé de l'écran (caisse tactile sans clavier) */
  const pressReceivedKey = (key: string) => {
    setReceivedCashStr(prevRaw => {
      const prev = prevRaw.replace('.', ',');
      if (key === 'del') return prev.slice(0, -1);
      if (key === ',') return prev.includes(',') ? prev : (prev || '0') + ',';
      const next = prev === '0' ? key : prev + key;
      const [whole, dec = ''] = next.split(',');
      if (whole.length > 5 || dec.length > 2) return prev;
      return next;
    });
  };

  const handleUpdateCashFloat = async (driver: DriverProfile, amt: number, mode: 'add' | 'set' = 'add') => {
    if (cashReloadingRef.current) return;
    if (mode === 'add' && amt <= 0) return;
    cashReloadingRef.current = true;
    setDriverForCashReload(null);
    try {
      // Valeur relue juste avant d'écrire : celle de l'écran peut dater (autre caisse, clôture du livreur)
      const { data: liveProf, error: readErr } = await supabase
        .from('profiles')
        .select('id, cash_float')
        .eq('id', driver.id)
        .eq('restaurant_id', activeRestoId)
        .maybeSingle();
      if (readErr || !liveProf) {
        toast.error('Échec, réessayez', { duration: 4000 });
        return;
      }
      const before = Number(liveProf.cash_float || 0);
      const newFloat = Math.round(Math.max(0, mode === 'set' ? amt : before + amt) * 100) / 100;
      if (newFloat === before) {
        setDrivers(prev => prev.map(d => d.id === driver.id ? { ...d, cash_float: before } : d));
        return;
      }
      // Écriture seulement si la sacoche n'a pas bougé depuis la relecture (deux caisses en même temps)
      const base = supabase
        .from('profiles')
        .update({ cash_float: newFloat })
        .eq('id', driver.id)
        .eq('restaurant_id', activeRestoId);
      const { data: updatedProf, error } = await (liveProf.cash_float === null || liveProf.cash_float === undefined
        ? base.is('cash_float', null)
        : base.eq('cash_float', liveProf.cash_float)
      ).select('id');
      if (error || !updatedProf || updatedProf.length === 0) {
        toast.error(error ? 'Échec, réessayez' : 'Sacoche non enregistrée, réessayez', { duration: 4000 });
        void refreshDriversRef.current();
        return;
      }
      setDrivers(prev => prev.map(d => d.id === driver.id ? { ...d, cash_float: newFloat } : d));
      sendSignal('livreurs');
      toast.success(`Sacoche ${money(newFloat)}`);
    } finally {
      cashReloadingRef.current = false;
    }
  };

  /** Session de caisse ouverte (null = aucune, undefined = lecture ratée). */
  const findOpenSessionId = async (): Promise<string | null | undefined> => {
    const { data, error } = await supabase
      .from('cash_sessions')
      .select('id')
      .eq('restaurant_id', activeRestoId)
      .eq('status', 'OPEN')
      .is('closed_at', null)
      .order('opened_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return undefined;
    return data?.id || null;
  };

  const printDriverTicket = (payload: any) => {
    if (!(window as any).electronAPI?.printReceipt) return false;
    Promise.resolve((window as any).electronAPI.printReceipt({ type: 'DRIVER_SETTLEMENT', ...payload }))
      .then((res: any) => {
        if (res && res.success === false) {
          toast.error(`Impression ticket livreur impossible : ${res.error || 'imprimante indisponible'}`, { duration: 5000 });
        }
      })
      .catch(() => {
        toast.error("Erreur d'impression du ticket livreur", { duration: 5000 });
      });
    return true;
  };

  const handleRequestSettle = async (driver: DriverProfile) => {
    if (settlingRef.current) return;
    setSettleError(null);
    const fin = getFinancials(driver.id);
    const driverName = driver.customer_name || driver.email || 'Livreur';
    if (fin.inTransitCount > 0) {
      const msg = `${driverName} : ${fin.inTransitCount} course(s) en route`;
      setSettleError(msg);
      toast.error(msg, { duration: 6000 });
      return;
    }
    if (fin.unpaid.length > 0) {
      // Des commandes vont être encaissées : même droit que l'encaissement depuis le suivi
      if (!(await requirePermission('encaisser'))) return;
      const sessionId = await findOpenSessionId();
      cachedOpenSessionRef.current = sessionId;
      // Jamais d'encaissement sans session ouverte : la vente garderait une session déjà clôturée (dans aucun Z)
      if (!sessionId) {
        const msg = sessionId === undefined ? 'Connexion impossible, réessayez' : 'Ouvrez la caisse pour encaisser';
        setSettleError(msg);
        toast.error(msg, { duration: 6000 });
        return;
      }
      setConfirmNoOpenSession(false);
    } else {
      cachedOpenSessionRef.current = undefined;
      setConfirmNoOpenSession(false);
    }
    setConfirmSettleDriver(driver);
  };

  const handleSettleAndLogout = async (driver: DriverProfile) => {
    if (settlingRef.current) return;
    setConfirmSettleDriver(null);
    setConfirmNoOpenSession(false);
    setSettleError(null);
    const fin = getFinancials(driver.id);
    const driverName = driver.customer_name || driver.email || 'Livreur';

    if (fin.inTransitCount > 0) {
      const msg = `${driverName} : ${fin.inTransitCount} course(s) en route`;
      setSettleError(msg);
      toast.error(msg, { duration: 6000 });
      return;
    }

    settlingRef.current = true;
    setIsSettling(true);
    const nowIso = new Date().toISOString();
    const parsedReceived = parseFloat(receivedCashStr.replace(',', '.'));
    const collectedAmt = receivedCashStr.trim() !== '' && !isNaN(parsedReceived) ? parsedReceived : fin.due;
    const deliveredIds = fin.delivered.map(o => o.id);
    let settledOrderIds: (string | number)[] = [];

    const rollbackSettledOrders = async () => {
      if (settledOrderIds.length === 0) return;
      try {
        await supabase
          .from('orders')
          .update({ is_settled: false, settled_at: null })
          .in('id', settledOrderIds)
          .eq('restaurant_id', activeRestoId);
      } catch (rbErr) {
        console.error('Rollback is_settled échoué :', rbErr);
      }
    };

    try {
      // 1. Les commandes non payées passent en payées, toujours dans la session de caisse ouverte
      //    (relue à l'instant : jamais de paiement rattaché à une session déjà clôturée)
      if (fin.unpaid.length > 0) {
        const sessionId = await findOpenSessionId();
        cachedOpenSessionRef.current = undefined;
        if (!sessionId) {
          const stop: any = new Error(sessionId === undefined ? 'Connexion impossible, réessayez' : 'Ouvrez la caisse pour encaisser');
          stop.plain = true;
          throw stop;
        }
        for (const o of fin.unpaid) {
          const isCash = (unpaidChoice[String(o.id)] ?? defaultUnpaidChoice(o)) === 'cash';
          const payPatch: Record<string, any> = {
            is_paid: true,
            payment_status: 'paid',
            payment_method: isCash ? 'Espèces' : 'Carte bancaire',
            cash_amount: isCash ? orderTotal(o) : 0,
          };
          payPatch.session_id = sessionId;
          const { data: paidRows, error } = await supabase
            .from('orders')
            .update(payPatch)
            .eq('id', o.id)
            .eq('restaurant_id', activeRestoId)
            .not('is_paid', 'is', true) // déjà encaissée ailleurs : son paiement est gardé
            .select('id');
          if (error) throw error;
          // Aucune ligne écrite : encaissée ailleurs entre-temps (on continue) ou écriture refusée (on arrête,
          // rien n'est soldé et la sacoche n'est pas remise à 0)
          if (!paidRows || paidRows.length === 0) {
            const { data: check, error: checkErr } = await supabase
              .from('orders')
              .select('id, is_paid')
              .eq('id', o.id)
              .maybeSingle();
            if (checkErr || check?.is_paid !== true) {
              const stop: any = new Error(`#${orderNum(o)} non encaissée : clôture arrêtée, réessayez`);
              stop.plain = true;
              throw stop;
            }
          }
        }
      }

      // 2. Courses soldées d'abord (avant de remettre la sacoche à 0 €) : si la base refuse,
      //    la sacoche et le service restent intacts.
      if (deliveredIds.length > 0) {
        const { data: settledRows, error: settleOrdersErr } = await supabase
          .from('orders')
          .update({ is_settled: true, settled_at: nowIso })
          .in('id', deliveredIds)
          .eq('restaurant_id', activeRestoId)
          .select('id');
        if (settleOrdersErr) throw settleOrdersErr;
        settledOrderIds = (settledRows || []).map((r: any) => r.id);
        if (settledOrderIds.length < deliveredIds.length) {
          await rollbackSettledOrders();
          throw new Error(`Clôture annulée : seulement ${settledOrderIds.length}/${deliveredIds.length} course(s) soldée(s) en base`);
        }
      }

      // 3. Fin de service (shift)
      const { error: shiftErr } = await supabase
        .from('driver_shifts')
        .update({ is_active: false, ended_at: nowIso, total_deliveries: fin.count, total_cash_collected: fin.cash })
        .eq('restaurant_id', activeRestoId)
        .eq('driver_id', driver.id)
        .eq('is_active', true);
      if (shiftErr) {
        await rollbackSettledOrders();
        throw shiftErr;
      }

      // 4. Profil livreur hors ligne + sacoche à 0 € (toléré si ancien livreur sans fiche locale)
      const { data: updatedProf, error: profileErr } = await supabase
        .from('profiles')
        .update({ is_driver_online: false, cash_float: 0 })
        .eq('id', driver.id)
        .eq('restaurant_id', activeRestoId)
        .select('id');
      if (profileErr) {
        await rollbackSettledOrders();
        throw profileErr;
      }
      if (driver.is_driver && (!updatedProf || updatedProf.length === 0)) {
        await rollbackSettledOrders();
        throw new Error('Mise hors ligne refusée par la base (badge caisse ?)');
      }

      setOrders(prev => prev.map(o => deliveredIds.includes(o.id) ? { ...o, is_settled: true, settled_at: nowIso } : o));
      setDrivers(prev => prev.map(d => d.id === driver.id ? { ...d, is_driver_online: false, cash_float: 0 } : d));
      sendSignal('livreurs');

      const ticketSent = printDriverTicket({
        title: 'CLÔTURE LIVREUR',
        driverName,
        date: new Date().toLocaleString('fr-FR'),
        totalCourses: fin.count,
        cashOrders: fin.cash.toFixed(2),
        cbTotal: fin.card.toFixed(2),
        cashFloat: fin.float.toFixed(2),
        expectedTotal: fin.due.toFixed(2),
        collectedTotal: collectedAmt.toFixed(2),
        orders: fin.delivered.map(o => {
          const kind = getPayKind(o);
          const choice = kind === 'unpaid' ? (unpaidChoice[String(o.id)] ?? defaultUnpaidChoice(o)) : null;
          return {
            number: orderNum(o),
            client: o.customer_name || '',
            total: orderTotal(o).toFixed(2),
            mode: choice ? (choice === 'cash' ? 'ESP' : 'CB') : PAY_BADGE[kind].label
          };
        })
      });

      toast.success(`${driverName} clôturé`);
      if (!ticketSent) toast.warning('Ticket non imprimé', { duration: 6000 });
      setSettleError(null);
      setSelectedDriverIdForSettlement(null);
      setReceivedCashStr('');
      setShowReceivedPad(false);
      setUnpaidChoice({});
      void refreshPastShifts();
    } catch (err: any) {
      console.error('Erreur clôture livreur :', err);
      const msg = err?.plain ? err.message : `Erreur clôture${err?.message ? ` : ${err.message}` : ''}`;
      setSettleError(msg);
      toast.error(msg, { duration: 6000 });
      loadInitialData();
    } finally {
      settlingRef.current = false;
      setIsSettling(false);
    }
  };

  const handlePrintPastShift = (shift: DriverShiftHistory) => {
    const driver = drivers.find(d => d.id === shift.driver_id);
    const ok = printDriverTicket({
      title: 'DUPLICATA CLÔTURE LIVREUR',
      driverName: driver?.customer_name || driver?.email || 'Livreur',
      date: new Date(shift.ended_at || shift.started_at).toLocaleString('fr-FR'),
      totalCourses: shift.total_deliveries || 0,
      cashOrders: Number(shift.total_cash_collected || 0).toFixed(2),
      expectedTotal: Number(shift.total_cash_collected || 0).toFixed(2)
    });
    if (ok) toast.success('Duplicata imprimé');
    else toast.error('Uniquement sur la caisse');
  };

  // Livreurs affichés sur la Carte : uniquement les livreurs actifs du restaurant
  const mapDrivers = useMemo(() => drivers.filter(d => d.is_driver), [drivers]);

  const targetedMapDriver = useMemo(() => {
    if (activeDriverIdForMap) {
      const found = mapDrivers.find(d => String(d.id) === String(activeDriverIdForMap));
      if (found) return found;
    }
    return mapDrivers.find(d => d.is_driver_online && d.latitude != null && d.longitude != null)
      || mapDrivers.find(d => d.is_driver_online)
      || mapDrivers.find(d => d.latitude != null && d.longitude != null)
      || mapDrivers[0]
      || null;
  }, [activeDriverIdForMap, mapDrivers]);

  const targetedOverview = useMemo(
    () => targetedMapDriver ? getDriverOverview(targetedMapDriver.id) : null,
    [targetedMapDriver, getDriverOverview]
  );

  const mapDriverItems = useMemo<MapDriverItem[]>(() => {
    return mapDrivers.map(d => {
      const ov = getDriverOverview(d.id);
      const fresh = gpsFresh(d, now);
      return {
        id: d.id,
        name: d.customer_name || d.email || 'Livreur',
        lat: d.latitude != null ? Number(d.latitude) : null,
        lng: d.longitude != null ? Number(d.longitude) : null,
        isOnline: d.is_driver_online,
        isFreshGps: fresh,
        inTransitCount: ov.inTransitCount,
        isReturning: ov.isReturning,
        speedKmh: d.is_driver_online && fresh && d.speed && Number(d.speed) > 0.5
          ? Math.round(Number(d.speed) * 3.6)
          : null,
        gpsAgeLabel: formatGpsAge(d.location_updated_at, now),
      };
    });
  }, [mapDrivers, getDriverOverview, now]);

  const mapDestination = useMemo(() => {
    const cur = targetedOverview?.currentOrder;
    if (!cur?.customer_address) return null;
    return {
      orderNumber: String(orderNum(cur)),
      address: cur.customer_address,
      customerName: cur.customer_name,
    };
  }, [targetedOverview?.currentOrder?.id, targetedOverview?.currentOrder?.customer_address]);

  const openDriverOnMap = (driverId: string) => {
    setActiveDriverIdForMap(driverId);
    setSubTab('map');
  };

  const selectDriverForSettlement = (id: string) => {
    setSelectedDriverIdForSettlement(id);
    setReceivedCashStr('');
    setShowReceivedPad(false);
    setUnpaidChoice({});
    setSettleError(null);
  };

  // ── RENDU ──
  const tabBtn = (active: boolean, activeCls: string) =>
    `${TOUCH} after:inset-x-0 after:-inset-y-1 h-9 px-3.5 rounded-lg text-xs font-black tracking-wide flex items-center gap-2 transition-all active:scale-95 shrink-0 ${
      active
        ? `${activeCls} shadow-lg`
        : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
    }`;

  const segBtn = (active: boolean) =>
    `${TOUCH} after:inset-x-0 after:-inset-y-2 h-7 px-2.5 rounded-md text-[11px] font-bold transition-colors ${
      active ? 'bg-white/15 text-white shadow-sm' : 'text-slate-400 hover:text-white'
    }`;

  const settleFin = selectedDriverForSettlement ? getFinancials(selectedDriverForSettlement.id) : null;
  const receivedNum = parseFloat(receivedCashStr.replace(',', '.'));
  const changeDue = settleFin && !isNaN(receivedNum) ? Math.max(0, receivedNum - settleFin.due) : 0;
  const missingCash = settleFin && !isNaN(receivedNum) && receivedCashStr.trim() !== '' ? Math.max(0, settleFin.due - receivedNum) : 0;

  return (
    <div className="flex flex-col h-full w-full bg-[#090D16] text-slate-100 font-helvetica select-none">

      {/* ── BARRE DU HAUT (Style console Uber / Deliveroo) ── */}
      <div className="bg-[#111827] px-3.5 h-14 border-b border-white/[0.08] flex items-center justify-between shrink-0 gap-3">
        {/* Onglets principaux en barre segmentée */}
        <div className="flex items-center gap-1 bg-[#090D16] p-1 rounded-xl border border-white/[0.08] overflow-x-auto no-scrollbar">
          <button onClick={() => setSubTab('dispatch')} className={tabBtn(subTab === 'dispatch', 'bg-blue-600 text-white')}>
            <Send className="w-3.5 h-3.5" />
            <span>Courses</span>
            {unassignedOrders.length > 0 && (
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none tabular-nums ${subTab === 'dispatch' ? 'bg-white/20 text-white' : 'bg-amber-500 text-slate-950'}`}>
                {unassignedOrders.length}
              </span>
            )}
          </button>
          <button onClick={() => setSubTab('map')} className={tabBtn(subTab === 'map', 'bg-amber-500 text-slate-950')}>
            <Compass className="w-3.5 h-3.5" />
            <span>Carte</span>
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none tabular-nums flex items-center gap-1 ${subTab === 'map' ? 'bg-slate-950/20 text-slate-950' : 'bg-emerald-500/15 text-emerald-400'}`}>
              <span className={`w-1.5 h-1.5 rounded-full ${onlineDrivers.length > 0 ? (subTab === 'map' ? 'bg-slate-950' : 'bg-emerald-400') : 'bg-slate-500'}`} />
              {onlineDrivers.length}
            </span>
          </button>
          <button onClick={() => setSubTab('settlement')} className={tabBtn(subTab === 'settlement', 'bg-[#04B855] text-white')}>
            <Banknote className="w-3.5 h-3.5" />
            <span>Caisse livreurs</span>
            {settlementDrivers.length > 0 && (
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none tabular-nums ${subTab === 'settlement' ? 'bg-white/20 text-white' : 'bg-[#04B855]/20 text-emerald-300'}`}>
                {settlementDrivers.length}
              </span>
            )}
          </button>
        </div>

        {/* Indicateurs live + filtres contextuels */}
        <div className="flex items-center gap-2 shrink-0">
          {incidentCount > 0 && (
            <button
              type="button"
              onClick={() => { setSubTab('dispatch'); setFilterType('failed'); }}
              title="Voir les incidents de livraison"
              className={`${TOUCH} after:inset-x-0 after:-inset-y-1.5 h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-black tabular-nums bg-red-600 hover:bg-red-500 text-white shadow-sm active:scale-95 transition-colors`}
            >
              <AlertTriangle className="w-3.5 h-3.5" /> {incidentCount} incident{incidentCount > 1 ? 's' : ''}
            </button>
          )}
          {lateCount > 0 && (
            <span title="Commandes en retard" className="h-8 px-2.5 rounded-lg flex items-center gap-1.5 text-xs font-black tabular-nums bg-red-500/20 border border-red-500/40 text-red-300">
              <Clock className="w-3.5 h-3.5 text-red-400" /> {lateCount} retard
            </span>
          )}
          <span title="Livreurs libres / en ligne" className="hidden sm:flex h-8 px-2.5 rounded-lg items-center gap-1.5 text-xs font-black tabular-nums bg-[#090D16] border border-white/[0.08] text-emerald-400">
            <Users className="w-3.5 h-3.5" /> {freeDriversCount}/{onlineDrivers.length}
            <span className="text-[10px] font-bold text-slate-400 hidden lg:inline">libres</span>
          </span>

          {subTab === 'dispatch' && (
            <div className="hidden md:flex items-center bg-[#090D16] p-1 rounded-lg border border-white/[0.08]">
              {[['all', 'Toutes'], ['late', 'Retard'], ['cash', 'Argent'], ['failed', 'Incidents']].map(([type, label]) => (
                <button key={type} onClick={() => setFilterType(type as any)} className={segBtn(filterType === type)}>{label}</button>
              ))}
            </div>
          )}
          {subTab === 'dispatch' && filterType !== 'all' && (
            <button
              type="button"
              onClick={() => setFilterType('all')}
              title="Enlever le filtre"
              className="md:hidden h-11 px-3 rounded-lg bg-white/15 text-white text-xs font-black flex items-center gap-1.5 active:scale-95 shrink-0"
            >
              {filterType === 'failed' ? 'Incidents' : filterType === 'late' ? 'Retard' : 'Argent'} <X className="w-3.5 h-3.5" />
            </button>
          )}

          {subTab === 'settlement' && (
            <div className="flex items-center bg-[#090D16] p-1 rounded-lg border border-white/[0.08]">
              <button onClick={() => setSettlementView('pending')} className={segBtn(settlementView === 'pending')}>À régler</button>
              <button onClick={() => setSettlementView('history')} className={segBtn(settlementView === 'history')}>
                <History className="w-3 h-3 inline -mt-0.5 mr-1" />{pastShifts.length}
              </button>
            </div>
          )}

          <button onClick={loadInitialData} title="Actualiser" className={`${TOUCH} after:-inset-1 h-9 w-9 rounded-lg bg-[#090D16] hover:bg-white/10 border border-white/[0.08] text-slate-300 hover:text-white flex items-center justify-center active:scale-95 transition-colors`}>
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin text-blue-400' : ''}`} />
          </button>
        </div>
      </div>

      {loadError && !loading && (
        <div className="px-3.5 py-1.5 bg-red-600/95 text-white text-xs font-black flex items-center justify-between gap-2 shrink-0">
          <span className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span className="truncate">Chargement impossible</span>
          </span>
          <button type="button" onClick={loadInitialData} disabled={refreshing} className="h-11 px-4 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-black flex items-center gap-1.5 active:scale-95 shrink-0">
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} /> Réessayer
          </button>
        </div>
      )}

      {/* ── CORPS ── */}
      <div className="flex-1 overflow-hidden p-3">
        {loading ? (
          <div className="h-full flex items-center justify-center"><RefreshCw className="w-8 h-8 animate-spin text-blue-500" /></div>
        ) : subTab === 'dispatch' ? (

          /* ═══ 1. DISPATCH ═══ */
          <div className="h-full grid grid-cols-1 md:grid-cols-2 gap-3 min-h-0">

            {/* À ASSIGNER */}
            <div className="bg-[#111827] rounded-2xl border border-white/[0.08] shadow-xl flex flex-col overflow-hidden">
              <ColumnHeader cls="bg-amber-500/20 text-amber-400" icon={Send} label="À assigner" count={unassignedOrders.length}>
                {selectedOrderIdsForBatch.length > 0 && (
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => setShowBatchAssignModal(true)} className={`${TOUCH} after:inset-x-0 after:-inset-y-1.5 h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-black uppercase flex items-center gap-1.5 active:scale-95 shadow-sm`}>
                      <Layers className="w-3.5 h-3.5" /> Tournée ({selectedOrderIdsForBatch.length})
                    </button>
                    <button onClick={() => setSelectedOrderIdsForBatch([])} title="Vider la sélection" className={`${TOUCH} after:-inset-1.5 h-8 w-8 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 flex items-center justify-center active:scale-95`}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </ColumnHeader>

              <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5 custom-scrollbar">
                {unassignedOrders.length === 0 ? (
                  loadError && orders.length === 0
                    ? <Empty icon={AlertTriangle} label="Chargement impossible" />
                    : <Empty icon={CheckCircle2} label="Rien à assigner" />
                ) : unassignedOrders.map(order => {
                  const isPicking = assigningOrderId === order.id;
                  const zone = extractZone(order.customer_address);
                  const isChecked = selectedOrderIdsForBatch.includes(order.id);
                  const isIncident = order.delivery_status === 'failed';
                  const incidentDriver = isIncident && order.driver_id
                    ? drivers.find(d => String(d.id) === String(order.driver_id))
                    : null;
                  const late = isLate(order);

                  return (
                    <div key={order.id} className={`bg-[#161F30] rounded-xl border overflow-hidden transition-all border-l-4 ${isIncident ? 'border-red-500/60 border-l-red-500' : isChecked ? 'border-purple-400/60 border-l-purple-400' : isPicking ? 'border-amber-400/60 border-l-amber-400' : late ? 'border-red-500/40 border-l-red-500' : 'border-white/[0.08] border-l-amber-500'}`}>
                      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-white/[0.03] border-b border-white/[0.06]">
                        <div className="flex items-center gap-2 min-w-0">
                          <button onClick={() => toggleBatch(order.id)} className={`${TOUCH} after:-inset-3 text-slate-400 hover:text-white shrink-0`} title="Ajouter à une tournée">
                            {isChecked ? <CheckSquare className="w-5 h-5 text-purple-400" /> : <Square className="w-5 h-5" />}
                          </button>
                          <span className="text-sm font-black text-white">#{orderNum(order)}</span>
                          <span className="text-sm font-black text-slate-300 tabular-nums">{money(orderTotal(order))}</span>
                          <PayBadge order={order} />
                          {zone && (
                            <button onClick={() => toggleZone(zone)} title="Sélectionner toute la zone" className={`${TOUCH} after:-inset-x-1 after:-inset-y-3 px-2 py-0.5 rounded-full text-[10px] font-black leading-none bg-purple-500/20 text-purple-300 hover:bg-purple-500/35`}>
                              {zone}
                            </button>
                          )}
                          {isIncident && <span className="px-2 py-0.5 rounded-full text-[10px] font-black leading-none bg-red-600 text-white">Incident</span>}
                        </div>
                        <TimerBadge order={order} now={now} defaultPrepTime={defaultPrepTime} />
                      </div>

                      <div className="px-3 py-2.5 text-xs font-bold space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-white font-black truncate">{order.customer_name || 'Client'}</span>
                          {order.customer_phone && <span className="text-slate-400 tabular-nums shrink-0">{order.customer_phone}</span>}
                        </div>
                        <p className="text-slate-300 flex items-start gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <span className="break-words">{order.customer_address || 'Adresse manquante'}</span>
                        </p>
                        {order.customer_address_complement && (
                          <p className="text-amber-300 text-[11px] pl-5">{order.customer_address_complement}</p>
                        )}
                        {order.comment && (
                          <p className={`text-[11px] rounded-lg border-l-2 px-2 py-1.5 mt-1 ${isIncident ? 'text-red-200 bg-red-500/15 border-red-500 font-black' : 'text-amber-200 bg-amber-500/10 border-amber-500'}`}>
                            {isIncident && incidentDriver ? `${incidentDriver.customer_name || 'Livreur'} : ` : ''}{order.comment}
                          </p>
                        )}
                        {isIncident && !order.comment && incidentDriver && (
                          <p className="text-red-200 text-[11px] bg-red-500/15 rounded-lg border-l-2 border-red-500 px-2 py-1.5 mt-1 font-black">
                            Incident signalé par {incidentDriver.customer_name || 'Livreur'}
                          </p>
                        )}
                      </div>

                      {isPicking ? (
                        <div className="px-3 pb-3">
                          {driversForPicker.length === 0 && (
                            <div className="h-11 rounded-lg flex items-center justify-center gap-1.5 bg-[#090D16] text-slate-500 text-[11px] font-black uppercase">
                              <Users className="w-4 h-4" /> Aucun livreur en ligne
                            </div>
                          )}
                          <div className="grid grid-cols-2 gap-1.5 max-h-40 overflow-y-auto custom-scrollbar">
                            {driversForPicker.map(d => {
                              const load = driverLoad[d.id] || 0;
                              return (
                                <button key={d.id} onClick={() => handleAssign([order.id], d.id)} className={`h-11 px-2.5 rounded-lg text-left text-xs font-black flex items-center justify-between gap-1 border active:scale-95 transition-colors ${d.is_driver_online ? 'bg-[#090D16] border-white/15 text-white hover:bg-blue-600 hover:border-blue-400' : 'bg-[#090D16]/60 border-white/5 text-slate-500 hover:bg-slate-800'}`}>
                                  <span className="flex items-center gap-1.5 min-w-0">
                                    <span className={`w-2 h-2 rounded-full shrink-0 ${d.is_driver_online ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                                    <span className="truncate">{d.customer_name || d.email}</span>
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums shrink-0 ${load ? 'bg-blue-500/25 text-blue-200' : 'bg-emerald-500/20 text-emerald-300'}`}>{load || 'libre'}</span>
                                </button>
                              );
                            })}
                          </div>
                          <button onClick={() => setAssigningOrderId(null)} className={`${TOUCH} after:inset-x-0 after:-inset-y-1.5 w-full h-8 mt-1.5 rounded-lg bg-white/[0.06] hover:bg-white/10 text-slate-300 text-[11px] font-black uppercase`}>Annuler</button>
                        </div>
                      ) : (
                        <div className="px-3 pb-3 flex items-center gap-2">
                          <button onClick={() => { setConfirmCancelIncidentId(null); setAssigningOrderId(order.id); }} className="flex-1 h-10 rounded-lg bg-blue-600 hover:bg-blue-500 active:scale-[0.99] text-white font-black text-xs uppercase flex items-center justify-center gap-1.5 transition-colors">
                            <Send className="w-3.5 h-3.5" /> {isIncident ? 'Réassigner' : 'Assigner'}
                          </button>
                          {isIncident && (
                            confirmCancelIncidentId === order.id ? (
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleCancelIncident(order)}
                                  className="h-10 px-3 rounded-lg bg-red-600 hover:bg-red-500 text-white font-black text-xs uppercase active:scale-95 transition-colors"
                                >
                                  Confirmer
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmCancelIncidentId(null)}
                                  className="h-10 w-10 rounded-lg bg-white/10 hover:bg-white/20 text-slate-200 flex items-center justify-center active:scale-95"
                                  title="Annuler"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmCancelIncidentId(order.id)}
                                className="h-10 px-3 rounded-lg bg-red-500/15 hover:bg-red-600 border border-red-500/40 text-red-300 hover:text-white font-black text-xs uppercase flex items-center gap-1 active:scale-95 transition-colors shrink-0"
                                title="Annuler définitivement cette commande en incident"
                              >
                                <X className="w-3.5 h-3.5" /> Annuler
                              </button>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* EN ROUTE — GROUPÉ PAR LIVREUR */}
            <div className="bg-[#111827] rounded-2xl border border-white/[0.08] shadow-xl flex flex-col overflow-hidden">
              <ColumnHeader cls="bg-blue-500/20 text-blue-400" icon={Bike} label="En route" count={enRouteFiltered.length} />

              <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5 custom-scrollbar">
                {tours.length === 0 ? (
                  <Empty icon={Bike} label="Aucune course en route" />
                ) : tours.map(({ driverId, driver, orders: list }) => {
                  const hasGps = gpsFresh(driver, now);
                  return (
                    <div key={driverId} className="rounded-xl border border-white/[0.08] bg-[#161F30] overflow-hidden">
                      <div className="flex items-center justify-between gap-2 px-3 h-11 bg-white/[0.03] border-b border-white/[0.06]">
                        <button onClick={() => openDriverOnMap(driverId)} className="flex items-center gap-2 min-w-0 hover:text-amber-300 transition-colors" title="Voir sur la carte">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${hasGps ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                          <span className="font-black text-sm text-white truncate">{driver?.customer_name || 'Livreur'}</span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-600 text-white leading-none">{list.length}</span>
                          <span className={`text-[10px] font-bold ${hasGps ? 'text-emerald-400' : 'text-slate-500'}`}>
                            {formatGpsAge(driver?.location_updated_at, now)}
                          </span>
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {driver?.phone && (
                            <a href={`tel:${driver.phone}`} title={driver.phone} className={`${TOUCH} after:inset-x-0 after:-inset-y-2 h-7 px-2.5 rounded-lg bg-emerald-600/90 hover:bg-emerald-500 text-white text-[10px] font-black flex items-center gap-1 tabular-nums`}>
                              <Phone className="w-3 h-3" /> {driver.phone}
                            </a>
                          )}
                          <button onClick={() => openDriverOnMap(driverId)} title="Voir sur la carte" className={`${TOUCH} after:-inset-2 h-7 w-7 rounded-lg bg-white/[0.08] hover:bg-white/15 flex items-center justify-center`}>
                            <Navigation className="w-3.5 h-3.5 text-amber-300" />
                          </button>
                        </div>
                      </div>

                      <div className="divide-y divide-white/[0.06]">
                        {list.map((order, idx) => (
                          <div key={order.id} className="px-3 py-2 flex items-center gap-2.5">
                            <span className={`w-6 h-6 rounded-full shrink-0 flex items-center justify-center text-[11px] font-black ${idx === 0 ? 'bg-amber-500 text-slate-950' : 'bg-white/10 text-slate-300'}`}>{idx + 1}</span>
                            <div className="min-w-0 flex-1 text-xs font-bold">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-black text-white">#{orderNum(order)}</span>
                                <span className="text-slate-300 tabular-nums">{money(orderTotal(order))}</span>
                                <PayBadge order={order} />
                                <TimerBadge order={order} now={now} defaultPrepTime={defaultPrepTime} />
                              </div>
                              <p className="text-slate-400 truncate mt-0.5">
                                {order.customer_address || 'Adresse manquante'}
                                {order.customer_address_complement && <span className="text-amber-300"> · {order.customer_address_complement}</span>}
                              </p>
                            </div>
                            <button onClick={() => handleMarkDelivered(order)} title="Marquer livrée" className={`${TOUCH} after:inset-x-0 after:-inset-y-1 h-9 px-3 rounded-lg bg-[#04B855] hover:bg-[#039d48] text-white text-[11px] font-black uppercase flex items-center gap-1 active:scale-95 shrink-0`}>
                              <Check className="w-4 h-4" /> Livrée
                            </button>
                            <button onClick={() => handleUnassign(order)} title="Remettre à assigner" className={`${TOUCH} after:-inset-1 h-9 w-9 rounded-lg bg-white/[0.07] hover:bg-red-600 text-slate-300 hover:text-white flex items-center justify-center active:scale-95 shrink-0 transition-colors`}>
                              <Undo2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

        ) : subTab === 'map' ? (

          /* ═══ 2. CARTE LIVE (Style Uber Eats / Deliveroo) ═══ */
          <div className="h-full grid grid-cols-1 md:grid-cols-12 gap-3 min-h-0">

            <div className="md:col-span-4 xl:col-span-3 bg-[#111827] rounded-2xl border border-white/[0.08] shadow-xl flex flex-col overflow-hidden min-h-0">
              <ColumnHeader cls="bg-emerald-500/20 text-emerald-400" icon={Users} label="Flotte" count={mapDrivers.length}>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-[10px] font-black text-emerald-400">{onlineDrivers.length} en ligne</span>
              </ColumnHeader>

              <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5 custom-scrollbar">
                {mapDrivers.length === 0 ? (
                  <Empty icon={Users} label="Aucun livreur" />
                ) : (() => {
                  const onlineMapDrivers = mapDrivers.filter(d => d.is_driver_online);
                  const offlineMapDrivers = mapDrivers.filter(d => !d.is_driver_online);

                  const renderMapDriverCard = (d: DriverProfile) => {
                    const ov = getDriverOverview(d.id);
                    const isSel = targetedMapDriver?.id === d.id;
                    const hasGps = d.latitude != null && d.longitude != null;
                    const fresh = gpsFresh(d, now);
                    const progressPct = ov.totalCount > 0 ? Math.round((ov.deliveredCount / ov.totalCount) * 100) : 0;
                    const state = ov.inTransitCount > 0
                      ? { label: `${ov.currentStepNumber}/${ov.totalCount}`, cls: 'bg-amber-500 text-slate-950' }
                      : !d.is_driver_online
                      ? { label: 'Hors ligne', cls: 'bg-white/10 text-slate-400' }
                      : ov.isReturning
                      ? { label: 'Retour', cls: 'bg-purple-500/25 text-purple-200' }
                      : { label: 'Libre', cls: 'bg-emerald-500/20 text-emerald-300' };

                    return (
                      <button key={d.id} onClick={() => setActiveDriverIdForMap(d.id)} className={`w-full text-left p-2.5 rounded-xl border transition-all ${isSel ? 'bg-blue-600/20 border-blue-400 shadow-md' : d.is_driver_online ? 'bg-[#161F30] border-white/[0.08] hover:border-white/25' : 'bg-[#0D1320] border-white/[0.05] opacity-75 hover:opacity-100'}`}>
                        <div className="flex justify-between items-center gap-2">
                          <span className="flex items-center gap-2 min-w-0">
                            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${fresh ? 'bg-emerald-400' : d.is_driver_online ? 'bg-amber-400' : 'bg-slate-600'}`} />
                            <span className="font-black text-sm text-white truncate">{d.customer_name || d.email}</span>
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase leading-none shrink-0 ${state.cls}`}>{state.label}</span>
                        </div>
                        <div className="mt-1.5 text-[11px] font-bold text-slate-400 truncate flex items-center gap-1.5">
                          <Navigation className={`w-3 h-3 shrink-0 ${fresh ? 'text-emerald-400' : d.is_driver_online ? 'text-amber-400' : 'text-slate-600'}`} />
                          {driverAddresses[d.id] || (hasGps ? (d.is_driver_online ? '…' : 'Dernière position') : 'Pas de GPS')}
                          <span className="text-slate-500">· {formatGpsAge(d.location_updated_at, now)}</span>
                        </div>
                        {ov.currentOrder && (
                          <div className="mt-1 text-[11px] font-black text-amber-300 truncate flex items-center gap-1.5">
                            <MapPin className="w-3 h-3 shrink-0" /> #{orderNum(ov.currentOrder)} · {ov.currentOrder.customer_address}
                          </div>
                        )}
                        {ov.totalCount > 0 && (
                          <div className="w-full h-1.5 rounded-full bg-slate-950 mt-2 overflow-hidden">
                            <div className="h-full rounded-full bg-emerald-500 transition-all duration-300" style={{ width: `${progressPct}%` }} />
                          </div>
                        )}
                      </button>
                    );
                  };

                  return (
                    <>
                      {/* Livreurs en ligne */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between px-1">
                          <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" /> En ligne
                          </span>
                          <span className="text-[10px] font-black text-slate-400 tabular-nums">{onlineMapDrivers.length}</span>
                        </div>
                        {onlineMapDrivers.length === 0 ? (
                          <div className="p-3 rounded-xl border border-dashed border-white/10 text-center text-[11px] font-bold text-slate-500">
                            Aucun livreur en ligne
                          </div>
                        ) : onlineMapDrivers.map(renderMapDriverCard)}
                      </div>

                      {/* Tiroir repliable : Livreurs hors ligne (fermé par défaut) */}
                      {offlineMapDrivers.length > 0 && (
                        <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                          <button
                            type="button"
                            onClick={() => setShowOfflineMapDrivers(v => !v)}
                            className={`${TOUCH} after:inset-x-0 after:-inset-y-1 w-full h-9 px-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.07] flex items-center justify-between text-left transition-colors`}
                          >
                            <span className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-slate-400">
                              {showOfflineMapDrivers ? <ChevronDown className="w-4 h-4 text-slate-300" /> : <ChevronRight className="w-4 h-4 text-slate-300" />}
                              Hors ligne
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-white/10 text-slate-300 tabular-nums">
                              {offlineMapDrivers.length}
                            </span>
                          </button>
                          {showOfflineMapDrivers && (
                            <div className="space-y-1.5">
                              {offlineMapDrivers.map(renderMapDriverCard)}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>

            <div className="md:col-span-8 xl:col-span-9 bg-[#111827] rounded-2xl border border-white/[0.08] shadow-xl overflow-hidden flex flex-col min-h-0">
              {targetedMapDriver ? (() => {
                const targetFresh = gpsFresh(targetedMapDriver, now);
                const targetGpsCls = targetFresh
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : targetedMapDriver.is_driver_online
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'bg-white/10 text-slate-400';
                const targetSpeedKmh = targetedMapDriver.is_driver_online && targetFresh && targetedMapDriver.speed && Number(targetedMapDriver.speed) > 0.5
                  ? Math.round(Number(targetedMapDriver.speed) * 3.6)
                  : null;
                const initials = String(targetedMapDriver.customer_name || targetedMapDriver.email || 'L').trim().slice(0, 2).toUpperCase();
                return (
                <>
                  <div className="bg-[#161F30] p-3 border-b border-white/[0.08] space-y-2.5 shrink-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="relative w-9 h-9 rounded-full bg-blue-600/25 border border-blue-400/40 flex items-center justify-center text-xs font-black text-blue-200 shrink-0">
                          {initials}
                          <span className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#161F30] ${targetFresh ? 'bg-emerald-400' : targetedMapDriver.is_driver_online ? 'bg-amber-400' : 'bg-slate-500'}`} />
                        </div>
                        <span className="font-black text-base text-white truncate">{targetedMapDriver.customer_name || targetedMapDriver.email}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black leading-none ${targetGpsCls}`}>
                          {targetedMapDriver.is_driver_online ? formatGpsAge(targetedMapDriver.location_updated_at, now) : 'Hors ligne'}
                        </span>
                        {targetSpeedKmh !== null && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-500/20 text-blue-300 leading-none tabular-nums">{targetSpeedKmh} km/h</span>
                        )}
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-purple-500/20 text-purple-300 leading-none tabular-nums" title="Sacoche">
                          <Coins className="w-3 h-3 inline -mt-0.5 mr-0.5" />{money(Number(targetedMapDriver.cash_float || 0))}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {targetedMapDriver.phone && (
                          <a href={`tel:${targetedMapDriver.phone}`} className={`${TOUCH} after:inset-x-0 after:-inset-y-1.5 h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1.5 tabular-nums transition-colors`}>
                            <Phone className="w-3.5 h-3.5" /> {targetedMapDriver.phone}
                          </a>
                        )}
                        <button onClick={() => openCashReload(targetedMapDriver)} className={`${TOUCH} after:inset-x-0 after:-inset-y-1.5 h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center gap-1.5 active:scale-95 transition-colors`}>
                          <Coins className="w-3.5 h-3.5" /> Sacoche
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-bold">
                      <div className={`bg-[#090D16] rounded-xl border px-3 py-2 flex items-center gap-2 min-w-0 ${targetFresh ? 'border-emerald-500/35' : 'border-white/[0.07]'}`}>
                        <Navigation className={`w-4 h-4 shrink-0 ${targetFresh ? 'text-emerald-400' : 'text-slate-500'}`} />
                        <span className="text-slate-100 truncate">
                          {driverAddresses[targetedMapDriver.id] || (targetedMapDriver.latitude != null
                            ? `${Number(targetedMapDriver.latitude).toFixed(4)}, ${Number(targetedMapDriver.longitude).toFixed(4)}`
                            : 'Pas de signal GPS')}
                        </span>
                      </div>
                      <div className={`bg-[#090D16] rounded-xl border px-3 py-2 flex items-center gap-2 min-w-0 ${targetedOverview?.currentOrder ? 'border-amber-500/45' : 'border-white/[0.07]'}`}>
                        <MapPin className={`w-4 h-4 shrink-0 ${targetedOverview?.currentOrder ? 'text-amber-400' : 'text-slate-600'}`} />
                        <span className={`truncate ${targetedOverview?.currentOrder ? 'text-white font-black' : 'text-slate-500'}`}>
                          {targetedOverview?.currentOrder
                            ? `#${orderNum(targetedOverview.currentOrder)} · ${targetedOverview.currentOrder.customer_address || '?'}${targetedOverview.currentOrder.customer_address_complement ? ` (${targetedOverview.currentOrder.customer_address_complement})` : ''}`
                            : targetedOverview?.isReturning ? 'Retour au restaurant' : 'Aucune course'}
                        </span>
                      </div>
                    </div>

                    {targetedOverview && targetedOverview.totalCount > 0 && (
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                        {targetedOverview.deliveredOrders.map(ord => (
                          <span key={ord.id} className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-black shrink-0 flex items-center gap-1">
                            <Check className="w-3 h-3" /> #{orderNum(ord)}
                          </span>
                        ))}
                        {targetedOverview.inTransitOrders.map((ord, idx) => (
                          <span key={ord.id} className={`px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 flex items-center gap-1 ${idx === 0 ? 'bg-amber-500 text-slate-950' : 'bg-white/10 text-slate-300'}`}>
                            {idx === 0 ? <Bike className="w-3 h-3" /> : <span className="tabular-nums">{idx + 1}</span>} #{orderNum(ord)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex-1 w-full relative min-h-[300px]">
                    <LiveDeliveryMap
                      drivers={mapDriverItems}
                      selectedDriverId={targetedMapDriver.id}
                      onSelectDriver={setActiveDriverIdForMap}
                      restaurantCoords={restaurantCoords}
                      destination={mapDestination}
                    />
                  </div>
                </>
                );
              })() : (
                <div className="flex-1 w-full relative min-h-[300px]">
                  <LiveDeliveryMap
                    drivers={mapDriverItems}
                    selectedDriverId={null}
                    onSelectDriver={setActiveDriverIdForMap}
                    restaurantCoords={restaurantCoords}
                    destination={null}
                  />
                </div>
              )}
            </div>
          </div>

        ) : settlementView === 'pending' ? (

          /* ═══ 3. CAISSE LIVREURS ═══ */
          <div className="h-full grid grid-cols-1 md:grid-cols-3 gap-3 min-h-0">
            <div className="bg-[#111827] rounded-2xl border border-white/[0.08] shadow-xl flex flex-col overflow-hidden">
              <ColumnHeader cls="bg-[#04B855]/20 text-emerald-400" icon={Banknote} label="À régler" count={settlementDrivers.length} />
              <div className="flex-1 overflow-y-auto p-2.5 space-y-2 custom-scrollbar">
                {settlementDrivers.length === 0 ? (
                  <Empty icon={CheckCircle2} label="Tout est réglé" />
                ) : settlementDrivers.map(d => {
                  const fin = getFinancials(d.id);
                  const isSel = selectedDriverForSettlement?.id === d.id;
                  return (
                    <button key={d.id} onClick={() => selectDriverForSettlement(d.id)} className={`w-full text-left p-3 rounded-xl border transition-all ${isSel ? 'bg-blue-600/20 border-blue-400 text-white shadow-md' : 'bg-[#161F30] border-white/[0.08] hover:border-white/25'}`}>
                      <div className="flex justify-between items-center font-black text-sm gap-2">
                        <span className="truncate text-white">{d.customer_name || d.email}</span>
                        <span className={`tabular-nums shrink-0 text-base ${isSel ? 'text-emerald-300' : 'text-amber-400'}`}>{money(fin.due)}</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-1.5 text-[10px] font-black flex-wrap">
                        <span className="px-2 py-0.5 rounded-full bg-white/[0.07] text-slate-300">{fin.count} livrée(s)</span>
                        {fin.inTransitCount > 0 && <span className="px-2 py-0.5 rounded-full bg-blue-500/25 text-blue-200">{fin.inTransitCount} en route</span>}
                        {fin.unpaid.length > 0 && <span className="px-2 py-0.5 rounded-full bg-red-600 text-white">{fin.unpaid.length} non payée(s)</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="md:col-span-2 bg-[#111827] rounded-2xl border border-white/[0.08] shadow-xl flex flex-col overflow-hidden min-h-0">
              {selectedDriverForSettlement && settleFin ? (
                <>
                  <div className="flex justify-between items-center px-4 h-12 bg-[#161F30] border-b border-white/[0.08] shrink-0">
                    <span className="text-base font-black text-white truncate">{selectedDriverForSettlement.customer_name || selectedDriverForSettlement.email}</span>
                    <button onClick={() => openCashReload(selectedDriverForSettlement)} className={`${TOUCH} after:inset-x-0 after:-inset-y-1.5 h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center gap-1.5 active:scale-95 transition-colors`}>
                      <Coins className="w-3.5 h-3.5" /> Sacoche
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-3.5 space-y-3 custom-scrollbar">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {[
                        { label: 'Espèces', value: settleFin.cash, cls: 'bg-[#161F30] border-amber-500/35 text-amber-400' },
                        { label: 'Sacoche', value: settleFin.float, cls: 'bg-[#161F30] border-purple-500/35 text-purple-300' },
                        { label: 'À remettre', value: settleFin.due, cls: 'bg-[#04B855]/15 border-[#04B855]/60 text-emerald-400' },
                        { label: 'CB', value: settleFin.card, cls: 'bg-[#161F30] border-white/10 text-slate-300' },
                      ].map(t => (
                        <div key={t.label} className={`rounded-xl border p-3 text-center ${t.cls}`}>
                          <span className="text-[10px] font-black uppercase tracking-wider block opacity-75">{t.label}</span>
                          <span className="text-xl font-black tabular-nums mt-0.5 block">{money(t.value)}</span>
                        </div>
                      ))}
                    </div>

                    {/* Commandes non payées : le livreur a encaissé, on choisit comment */}
                    {settleFin.unpaid.length > 0 && (
                      <div className="border-2 border-red-500/60">
                        <div className="px-2 h-8 bg-red-600 text-white text-[11px] font-black uppercase flex items-center gap-1.5">
                          <AlertTriangle className="w-3.5 h-3.5" /> Encaissé par le livreur
                        </div>
                        <div className="divide-y divide-slate-700">
                          {settleFin.unpaid.map(o => {
                            const choice = unpaidChoice[String(o.id)] ?? defaultUnpaidChoice(o);
                            return (
                              <div key={o.id} className="px-2 py-1.5 flex items-center justify-between gap-2 text-xs font-black">
                                <span className="truncate">#{orderNum(o)} <span className="text-slate-400 font-bold">{o.customer_name}</span></span>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="tabular-nums">{money(orderTotal(o))}</span>
                                  <div className="flex border border-slate-600">
                                    {(['cash', 'card'] as const).map(c => (
                                      <button key={c} onClick={() => setUnpaidChoice(prev => ({ ...prev, [String(o.id)]: c }))} className={`${TOUCH} after:inset-x-0 after:-inset-y-1.5 h-8 px-3 text-[11px] font-black ${choice === c ? (c === 'cash' ? 'bg-amber-500 text-slate-950' : 'bg-slate-500 text-white') : 'bg-slate-900 text-slate-400'}`}>
                                        {c === 'cash' ? 'ESP' : 'CB'}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="bg-slate-950 p-2.5 border border-slate-700 space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <div className="relative flex-1 min-w-[140px]">
                          <input
                            type="text"
                            readOnly
                            inputMode="none"
                            aria-label="Argent reçu"
                            value={receivedCashStr.replace('.', ',')}
                            onClick={() => setShowReceivedPad(v => !v)}
                            onKeyDown={e => {
                              if (/^\d$/.test(e.key)) pressReceivedKey(e.key);
                              else if (e.key === ',' || e.key === '.') pressReceivedKey(',');
                              else if (e.key === 'Backspace') pressReceivedKey('del');
                              else if (e.key === 'Delete') setReceivedCashStr('');
                            }}
                            placeholder={`Reçu · ${settleFin.due.toFixed(2)}`}
                            className="w-full h-11 bg-slate-900 border border-slate-700 px-3 font-black text-lg text-white outline-none focus:border-[#04B855] tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                          />
                          <span className="absolute right-3 top-2.5 text-slate-500 font-bold">€</span>
                        </div>
                        {[20, 50, 100].map(amt => (
                          <button key={amt} onClick={() => setReceivedCashStr(String(amt))} className="h-11 px-3 bg-slate-800 hover:bg-slate-700 text-white font-black text-xs active:scale-95">{amt}</button>
                        ))}
                        <button onClick={() => setReceivedCashStr(settleFin.due.toFixed(2))} className="h-11 px-3 bg-blue-600 text-white font-black text-xs active:scale-95">Exact</button>
                        <button onClick={() => setReceivedCashStr('')} className="h-11 w-11 bg-slate-800 text-slate-400 flex items-center justify-center"><X className="w-4 h-4" /></button>
                      </div>
                      {showReceivedPad && (
                        <div className="grid grid-cols-6 gap-1.5">
                          {['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'del'].map(key => (
                            <button key={key} type="button" onClick={() => pressReceivedKey(key)} aria-label={key === 'del' ? 'Effacer' : key}
                              className="h-12 bg-slate-800 border-2 border-slate-700 text-white font-black text-xl active:scale-95 flex items-center justify-center">
                              {key === 'del' ? <Delete className="w-5 h-5" /> : key}
                            </button>
                          ))}
                        </div>
                      )}
                      {changeDue > 0 && <div className="h-8 bg-[#04B855] text-white text-sm font-black flex items-center justify-center tabular-nums">Rendre {money(changeDue)}</div>}
                      {missingCash > 0 && <div className="h-8 bg-red-600 text-white text-sm font-black flex items-center justify-center tabular-nums">Manque {money(missingCash)}</div>}
                    </div>

                    <div className="space-y-1">
                      {settleFin.delivered.length === 0 ? (
                        <p className="text-[11px] font-black uppercase text-slate-600 text-center py-4">Aucune course livrée</p>
                      ) : settleFin.delivered.map(o => (
                        <div key={o.id} className="bg-slate-800/70 px-2 py-1.5 flex justify-between items-center text-xs font-bold gap-2">
                          <span className="truncate">#{orderNum(o)} <span className="text-slate-400">{o.customer_name}</span></span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            <span className="tabular-nums">{money(orderTotal(o))}</span>
                            <PayBadge order={o} />
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {settleError && (
                    <div className="px-3 py-2 bg-red-600/95 text-white text-xs font-black flex items-center justify-between gap-2 shrink-0">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                        <span className="break-words">{settleError}</span>
                      </span>
                      <button type="button" onClick={() => setSettleError(null)} aria-label="Fermer" className={`${TOUCH} after:-inset-3 shrink-0 p-0.5 hover:bg-red-700`}>
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  <button
                    onClick={() => handleRequestSettle(selectedDriverForSettlement)}
                    disabled={settleFin.inTransitCount > 0 || isSettling}
                    className={`w-full h-14 shrink-0 font-black text-sm uppercase flex items-center justify-center gap-2 active:scale-[0.99] transition-all ${settleFin.inTransitCount > 0 || isSettling ? 'bg-slate-700 text-slate-400 cursor-not-allowed' : 'bg-[#04B855] hover:bg-[#039d48] text-white'}`}
                  >
                    {isSettling ? <RefreshCw className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
                    {settleFin.inTransitCount > 0 ? `${settleFin.inTransitCount} course(s) en route` : `Encaisser ${money(settleFin.due)} & clôturer`}
                  </button>
                </>
              ) : (
                <Empty icon={Banknote} label="Choisissez un livreur" />
              )}
            </div>
          </div>

        ) : (

          /* ═══ 3b. CLÔTURES DU JOUR ═══ */
          <div className="h-full bg-[#111827] rounded-2xl border border-white/[0.08] shadow-xl flex flex-col overflow-hidden">
            <ColumnHeader cls="bg-white/10 text-slate-200" icon={History} label="Clôtures du jour" count={pastShifts.length}>
              <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-xs font-black text-amber-400 tabular-nums">{money(pastShifts.reduce((s, sh) => s + Number(sh.total_cash_collected || 0), 0))}</span>
            </ColumnHeader>

            <div className="flex-1 overflow-y-auto p-3 space-y-2 custom-scrollbar">
              {pastShifts.length === 0 ? (
                <Empty icon={History} label="Aucune clôture aujourd'hui" />
              ) : pastShifts.map(shift => {
                const driver = drivers.find(d => String(d.id) === String(shift.driver_id));
                return (
                  <div key={shift.id} className="bg-[#161F30] rounded-xl border border-white/[0.08] px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0 text-sm font-black">
                      <span className="text-white truncate">{driver?.customer_name || driver?.email || 'Livreur'}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-[#090D16] text-slate-400 tabular-nums">
                        {shift.ended_at ? new Date(shift.ended_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—'}
                      </span>
                      <span className="text-xs text-slate-400">{shift.total_deliveries || 0} course(s)</span>
                      <span className="text-amber-400 tabular-nums">{money(Number(shift.total_cash_collected || 0))}</span>
                    </div>
                    <button onClick={() => handlePrintPastShift(shift)} title="Réimprimer" className={`${TOUCH} after:inset-x-0 after:-inset-y-1 h-9 px-3 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-black flex items-center gap-1.5 active:scale-95 shrink-0 transition-colors`}>
                      <Printer className="w-4 h-4" /> Ticket
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ── SACOCHE : AJOUT DE MONNAIE ── */}
      {driverForCashReload && (
        <div className="fixed inset-0 z-[999999] bg-black/75 flex items-center justify-center p-4" onClick={() => setDriverForCashReload(null)}>
          <div className="bg-slate-900 border-2 border-amber-500 w-[380px] shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center px-3 h-11 bg-amber-500 text-slate-950">
              <span className="font-black text-sm uppercase flex items-center gap-1.5"><Coins className="w-4 h-4" /> {driverForCashReload.customer_name || 'Livreur'}</span>
              <button onClick={() => setDriverForCashReload(null)} aria-label="Fermer" className={`${TOUCH} after:-inset-3`}><X className="w-5 h-5" /></button>
            </div>
            <div className="p-3 space-y-3">
              <div className="grid grid-cols-2 gap-1.5">
                {([['add', 'Ajouter'], ['set', 'Corriger']] as const).map(([mode, label]) => (
                  <button key={mode} onClick={() => { setReloadMode(mode); setReloadInput(mode === 'set' ? String(Number(driverForCashReload.cash_float || 0)).replace('.', ',') : ''); }}
                    className={`h-10 font-black text-xs uppercase border-2 ${reloadMode === mode ? 'bg-amber-500 border-amber-500 text-slate-950' : 'bg-slate-800 text-white border-slate-700'}`}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="text-center">
                <div className="text-[11px] font-black uppercase text-slate-400">{reloadMode === 'add' ? 'Monnaie donnée' : 'Sacoche réelle'}</div>
                <div className="text-4xl font-black text-white tabular-nums h-12 leading-[48px]">{reloadInput === '' ? <span className="text-slate-600">0</span> : reloadInput} €</div>
                <div className="text-xs font-black text-slate-400 tabular-nums">
                  Actuelle {money(Number(driverForCashReload.cash_float || 0))}
                  {reloadMode === 'add' && reloadValue > 0 && <> · après {money(Number(driverForCashReload.cash_float || 0) + reloadValue)}</>}
                </div>
              </div>
              {reloadMode === 'add' && (
                <div className="grid grid-cols-4 gap-1.5">
                  {[10, 20, 30, 50].map(amt => (
                    <button key={amt} onClick={() => setReloadInput(String(amt))} className={`h-10 font-black text-sm border-2 ${reloadInput === String(amt) ? 'bg-amber-500 border-amber-500 text-slate-950' : 'bg-slate-800 text-white border-slate-700'}`}>
                      +{amt}
                    </button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-3 gap-1.5">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'del'].map(key => (
                  <button key={key} onClick={() => pressReloadKey(key)} aria-label={key === 'del' ? 'Effacer' : key}
                    className="h-12 bg-slate-800 border-2 border-slate-700 text-white font-black text-xl active:scale-95 flex items-center justify-center">
                    {key === 'del' ? <Delete className="w-5 h-5" /> : key}
                  </button>
                ))}
              </div>
              <button
                onClick={() => handleUpdateCashFloat(driverForCashReload, reloadValue, reloadMode)}
                disabled={reloadMode === 'add' ? reloadValue <= 0 : reloadInput === ''}
                className="w-full h-12 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-black text-sm uppercase flex items-center justify-center gap-1.5 active:scale-95">
                <Check className="w-4 h-4" /> {reloadMode === 'add' ? `Ajouter ${money(reloadValue)}` : `Sacoche à ${money(reloadValue)}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── TOURNÉE GROUPÉE ── */}
      {showBatchAssignModal && (
        <div className="fixed inset-0 z-[999999] bg-black/75 flex items-center justify-center p-4" onClick={() => setShowBatchAssignModal(false)}>
          <div className="bg-slate-900 border-2 border-purple-500 w-[420px] shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center px-3 h-11 bg-purple-600 text-white">
              <span className="font-black text-sm uppercase flex items-center gap-1.5"><Layers className="w-4 h-4" /> Tournée · {selectedOrderIdsForBatch.length}</span>
              <button onClick={() => setShowBatchAssignModal(false)} aria-label="Fermer" className={`${TOUCH} after:-inset-3`}><X className="w-5 h-5" /></button>
            </div>
            <div className="p-2 space-y-1 max-h-72 overflow-y-auto custom-scrollbar">
              {driversForPicker.length === 0 && (
                <div className="h-12 flex items-center justify-center gap-1.5 bg-slate-950 text-slate-500 text-xs font-black uppercase">
                  <Users className="w-4 h-4" /> Aucun livreur en ligne
                </div>
              )}
              {driversForPicker.map(d => {
                const load = driverLoad[d.id] || 0;
                return (
                  <button key={d.id} onClick={() => handleAssign(selectedOrderIdsForBatch, d.id)} className={`w-full h-12 px-3 flex justify-between items-center text-sm font-black active:scale-[0.99] border ${d.is_driver_online ? 'bg-slate-800 border-slate-700 text-white hover:bg-purple-600' : 'bg-slate-900 border-slate-800 text-slate-500 hover:bg-slate-700'}`}>
                    <span className="flex items-center gap-2 min-w-0">
                      <span className={`w-2 h-2 shrink-0 ${d.is_driver_online ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                      <span className="truncate">{d.customer_name || d.email}</span>
                    </span>
                    <span className={`px-1.5 text-[11px] tabular-nums ${load ? 'bg-blue-500/30 text-blue-200' : 'bg-emerald-500/20 text-emerald-300'}`}>{load || 'libre'}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── MODALE CONFIRMATION CLÔTURE LIVREUR (remplace window.confirm bloqué en kiosque/PWA) ── */}
      {confirmSettleDriver && (() => {
        const cFin = getFinancials(confirmSettleDriver.id);
        const cName = confirmSettleDriver.customer_name || confirmSettleDriver.email || 'Livreur';
        return (
          <div className="fixed inset-0 z-[999999] bg-black/75 flex items-center justify-center p-4" onClick={() => setConfirmSettleDriver(null)}>
            <div className="bg-slate-900 border-2 border-[#04B855] w-full max-w-sm shadow-2xl" onClick={e => e.stopPropagation()}>
              <div className="px-3 h-11 bg-[#04B855] text-white flex justify-between items-center font-black text-sm uppercase">
                <span>Clôturer {cName}</span>
                <button type="button" onClick={() => setConfirmSettleDriver(null)} aria-label="Fermer" className={`${TOUCH} after:-inset-3`}><X className="w-5 h-5" /></button>
              </div>
              <div className="p-4 space-y-4">
                <p className="text-sm font-bold text-slate-200 text-center">
                  Encaisser <span className="text-white font-black tabular-nums">{money(cFin.due)}</span> et passer <span className="text-white font-black">{cName}</span> hors ligne ?
                </p>
                {confirmNoOpenSession && cFin.unpaid.length > 0 && (
                  <div className="p-2.5 bg-amber-500/15 border border-amber-500/60 text-amber-200 text-xs font-bold leading-snug">
                    Aucune session de caisse ouverte : les {cFin.unpaid.length} commande(s) non payée(s) seront encaissées hors Z ouvert (clôture après minuit).
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmSettleDriver(null)}
                    className="h-12 bg-slate-800 hover:bg-slate-700 text-slate-200 font-black text-xs uppercase active:scale-95"
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSettleAndLogout(confirmSettleDriver)}
                    className="h-12 bg-[#04B855] hover:bg-[#039d48] text-white font-black text-xs uppercase active:scale-95"
                  >
                    Confirmer
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── INCIDENT SUR UNE COMMANDE PAYÉE : ANNULATION AVEC REMBOURSEMENT ── */}
      {cancelPaidTarget && (
        <CancelPaidOrderSheet
          order={cancelPaidTarget}
          restaurantId={activeRestoId}
          staffName={getCurrentUser()?.name || null}
          onClose={() => setCancelPaidTarget(null)}
          onDone={({ refund, reason }) => handlePaidIncidentCancelled(cancelPaidTarget, refund, reason)}
        />
      )}

    </div>
  );
};

export default DeliveryDispatchModal;
