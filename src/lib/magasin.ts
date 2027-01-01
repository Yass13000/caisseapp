// Stand : UN restaurant, tenu par plusieurs magasins (« Magasin 1 », « Magasin 2 »). Carte, bornes, cuisine, clients et
// réglages sont communs ; seules les ventes et la caisse (donc le Z) sont à chaque magasin.
// La base range une vente dans le magasin de la caisse qui l'encaisse (docs/stands/17-un-seul-restaurant.sql).
// Tous les autres restaurants n'ont qu'un magasin, le 1 : rien à choisir, rien à l'écran.

import { useEffect, useState } from 'react';
import { supabase, getActiveRestaurantId } from '@/lib/supabaseClient';
import { ORDER_TYPE_ID } from '@/lib/orderTypes';

export type Magasin = { numero: number; nom: string; societe: string | null };

// ── Numéro de cette caisse ──────────────────────────────────────────────────
// Écrit avec son restaurant : reliée ailleurs, la caisse ne garde pas un vieux numéro.
const CLE = 'pos_magasin';
const api = () => (window as any).electronAPI;

const lireNumero = (resto: string): number | null => {
  let brut = '';
  try { brut = localStorage.getItem(CLE) || String(api()?.getSetting?.(CLE, '') || ''); } catch { /* inconnu */ }
  const [r, n] = brut.split('|');
  return r === resto && Number(n) >= 1 ? Number(n) : null;
};

export const garderMagasin = (resto: string, numero: number | null) => {
  const v = numero ? `${resto}|${numero}` : '';
  try { localStorage.setItem(CLE, v); } catch { /* aussi dans le programme */ }
  try { api()?.setSetting?.(CLE, v); } catch { /* programme plus ancien : la page suffit */ }
  prevenir();
};

// ── Magasins du restaurant ──────────────────────────────────────────────────
const cle = (resto: string) => `magasins_${resto}`;
const ecouteurs = new Set<() => void>();
const prevenir = () => ecouteurs.forEach((f) => { try { f(); } catch { /* écran en erreur */ } });

/** undefined : jamais lu sur cet appareil. null : un seul magasin. */
const connus = (resto: string): Magasin[] | null | undefined => {
  try {
    const brut = localStorage.getItem(cle(resto));
    return brut === null ? undefined : JSON.parse(brut);
  } catch { return undefined; }
};

/** Relit la liste en base. Coupure : dernière liste connue. */
export const chargerMagasins = async (resto: string): Promise<Magasin[] | null | undefined> => {
  const { data, error } = await supabase.rpc('magasins_du_restaurant', { p_restaurant: resto });
  // Base d'avant les magasins : un seul partout. Sinon, coupure.
  if (error) return error.code === 'PGRST202' ? null : connus(resto);
  const liste = Array.isArray(data) && data.length > 1 ? (data as Magasin[]) : null;
  const avant = JSON.stringify(connus(resto));
  try { localStorage.setItem(cle(resto), JSON.stringify(liste)); } catch { /* relue au prochain démarrage */ }
  if (JSON.stringify(liste) !== avant) prevenir();
  return liste;
};

const resteAChoisir = (resto: string, liste: Magasin[] | null | undefined) =>
  !!liste && !liste.some((m) => m.numero === lireNumero(resto));

/** Numéro du magasin de cette caisse (1 pour tous les restaurants sans stand) */
export const magasinDeCaisse = (resto: string | null = getActiveRestaurantId()): number => (resto && lireNumero(resto)) || 1;

/**
 * Sait-on dans quel magasin est cette caisse ? Faux : base pas encore lue, ou numéro à choisir.
 * À demander avant de chercher ou d'ouvrir une caisse : se tromper de magasin mélangerait deux Z.
 */
export const magasinConnu = async (resto: string): Promise<boolean> => {
  if (lireNumero(resto)) return true;
  const liste = connus(resto) ?? await chargerMagasins(resto);
  return liste !== undefined && !resteAChoisir(resto, liste);
};

/** Magasins du restaurant (null sans stand), celui de cette caisse, et s'il faut le choisir */
export const useMagasins = (resto: string | null) => {
  const [, relire] = useState(0);
  useEffect(() => {
    if (!resto) return;
    const f = () => relire((n) => n + 1);
    ecouteurs.add(f);
    void chargerMagasins(resto);
    return () => { ecouteurs.delete(f); };
  }, [resto]);
  const liste = (resto && connus(resto)) || null;
  return { liste, numero: magasinDeCaisse(resto), aChoisir: !!resto && resteAChoisir(resto, liste) };
};

/** « Burger House · Magasin 2 » en haut de la caisse et sur le Z, jamais sur le ticket du client ; le nom seul sans stand */
export const nomDuMagasin = (resto: string | null | undefined, nom: string, numero?: number | null): string => {
  const m = resto ? connus(resto)?.find((x) => x.numero === (numero || lireNumero(resto))) : null;
  return m ? `${nom} · ${m.nom}` : nom;
};

/**
 * Commandes à régler proposées à cette caisse : les siennes, plus celles de la borne et de l'appli, que les deux
 * caisses peuvent encaisser. Les livraisons de l'appli restent à leur magasin, qui règle ses livreurs.
 */
export const aReglerIci = <T extends { or: (f: string) => any }>(requete: T, resto: string): T =>
  connus(resto)
    ? requete.or(`magasin.eq.${magasinDeCaisse(resto)},and(order_origin.in.(borne,app),or(order_type_id.is.null,order_type_id.neq.${ORDER_TYPE_ID.LIVRAISON}))`)
    : requete;
