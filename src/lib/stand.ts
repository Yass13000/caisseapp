// Stand : deux restaurants (deux sociétés) qui partagent une borne, une cuisine et un écran d'appel.
// Les commandes borne non payées arrivent sur les caisses des deux restaurants ; celle qui encaisse
// fait passer la commande dans son restaurant (fonction stand_encaisser en base). Voir docs/stands/AUDIT.md
//
// Hors stand (tous les restaurants actuels) : getStand() renvoie null et la caisse garde son chemin habituel.

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';

export type StandInfo = {
  stand_id: string;
  nom: string;
  hote: string;
  restaurants: { id: string; nom: string }[];
};

export type StandEncaissement = {
  ok: boolean;
  raison?: 'introuvable' | 'deja_encaissee' | 'annulee' | 'caisse_fermee';
  session_id?: string;
  order_number?: string;
};

const cacheKey = (resto: string) => `stand_info_${resto}`;
let current: { resto: string; info: StandInfo | null } | null = null;
const listeners = new Set<() => void>();

const readCache = (resto: string): StandInfo | null => {
  try {
    const raw = localStorage.getItem(cacheKey(resto));
    return raw ? (JSON.parse(raw) as StandInfo) : null;
  } catch {
    return null;
  }
};

/** Stand du restaurant, ou null (cas de tous les restaurants hors stand). Dernier état connu si la base ne répond pas. */
export const getStand = (resto?: string | null): StandInfo | null => {
  if (!resto) return null;
  if (current?.resto === resto) return current.info;
  return readCache(resto);
};

/** Relit le stand en base. En cas d'erreur (coupure), garde le dernier état connu. */
export const loadStand = async (resto?: string | null): Promise<StandInfo | null> => {
  if (!resto) return null;
  const { data, error } = await supabase.rpc('stand_du_restaurant', { p_restaurant: resto });
  if (error) return getStand(resto);
  const info = data && Array.isArray((data as any).restaurants) ? (data as StandInfo) : null;
  const before = JSON.stringify(getStand(resto));
  current = { resto, info };
  try {
    if (info) localStorage.setItem(cacheKey(resto), JSON.stringify(info));
    else localStorage.removeItem(cacheKey(resto));
  } catch { /* stockage plein : sans effet sur la caisse */ }
  if (JSON.stringify(info) !== before) listeners.forEach(l => { try { l(); } catch { /* écran en erreur */ } });
  return info;
};

export const onStandChange = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Le stand du restaurant, relu au montage de l'écran. null hors stand. */
export const useStand = (resto?: string | null): StandInfo | null => {
  const [info, setInfo] = useState<StandInfo | null>(() => getStand(resto));
  useEffect(() => {
    if (!resto) return;
    const off = onStandChange(() => setInfo(getStand(resto)));
    let alive = true;
    void loadStand(resto).then(i => { if (alive) setInfo(i); });
    return () => { alive = false; off(); };
  }, [resto]);
  return info;
};

/** Restaurant qui tient les bornes : l'hôte du stand pour ses deux caisses, sinon le restaurant lui-même */
export const restoDesBornes = (resto: string | null): string | null => getStand(resto)?.hote || resto;

/** Les autres restaurants du stand (vide hors stand) */
export const standPartnerIds = (resto?: string | null): string[] =>
  resto ? (getStand(resto)?.restaurants || []).map(r => r.id).filter(id => id !== resto) : [];

export const standRestaurantName = (resto: string | null | undefined, id: string): string =>
  getStand(resto)?.restaurants.find(r => r.id === id)?.nom || '';

/** Commande d'un autre restaurant du stand (borne de l'hôte), visible ici pour être encaissée */
export const isPartnerOrder = (resto: string | null | undefined, order: any): boolean =>
  !!order?.restaurant_id && order.restaurant_id !== resto && standPartnerIds(resto).includes(String(order.restaurant_id));

/** Encaisse une commande d'un autre restaurant du stand : elle passe dans le restaurant de cette caisse */
export const encaisserCommandeStand = async (
  orderId: string | number, resto: string, patch: Record<string, any>
): Promise<StandEncaissement> => {
  const { data, error } = await supabase.rpc('stand_encaisser', {
    p_order_id: Number(orderId),
    p_restaurant: resto,
    p_patch: patch,
  });
  if (error) throw error;
  return data as StandEncaissement;
};
