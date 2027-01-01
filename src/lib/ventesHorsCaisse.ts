import { supabase } from '@/lib/supabaseClient';

/**
 * Heure réelle d'une vente gardée hors ligne : inscrite dans sa référence (« offline-<heure>-… »).
 * Référence illisible ou heure impossible (horloge déréglée) : rien, la base met l'heure d'envoi.
 */
export const heureVenteHorsLigne = (offlineId: unknown, now = Date.now()): string | undefined => {
  const t = Number(/^offline-(\d{13})-/.exec(String(offlineId || ''))?.[1]);
  return t && t <= now && now - t < 30 * 86400000 ? new Date(t).toISOString() : undefined;
};

const MAX_JOURS = 7;

/**
 * Commandes payées pendant que la caisse était fermée (borne, appli, livreur) : elles n'ont aucune
 * session, donc aucun Z. Elles entrent dans la session ouverte. Sans effet si on la relance.
 * Limite : depuis la dernière clôture, 7 jours au plus. Rend le nombre rattaché, null si la base n'a pas répondu.
 */
export async function rattacherVentesCaisseFermee(restaurantId: string, sessionId: string): Promise<number | null> {
  try {
    const { data: ouverte, error: e1 } = await supabase.from('cash_sessions')
      .select('id, opened_at, status, closed_at, magasin')
      .eq('id', sessionId).eq('restaurant_id', restaurantId).maybeSingle();
    if (e1) return null;
    if (!ouverte || ouverte.closed_at || String(ouverte.status).toUpperCase() !== 'OPEN') return 0;

    const { data: avant, error: e2 } = await supabase.from('cash_sessions')
      .select('closed_at')
      .eq('restaurant_id', restaurantId).eq('magasin', ouverte.magasin).neq('id', sessionId).not('closed_at', 'is', null)
      .order('closed_at', { ascending: false }).limit(1).maybeSingle();
    if (e2) return null;
    if (!avant?.closed_at) return 0; // première ouverture : rien « depuis la dernière clôture »

    const depuis = new Date(Math.max(
      Date.parse(avant.closed_at),
      Date.parse(ouverte.opened_at) - MAX_JOURS * 86400000,
    )).toISOString();
    // settled_at : livraison prise avant la clôture, encaissée au livreur après
    const { data, error } = await supabase.from('orders')
      .update({ session_id: sessionId })
      .eq('restaurant_id', restaurantId).eq('magasin', ouverte.magasin)
      .is('session_id', null)
      .eq('is_paid', true)
      .neq('status', 'Annulée')
      .or(`created_at.gte.${depuis},settled_at.gte.${depuis}`)
      .select('id, created_at, settled_at');
    return error ? null : (data?.length ?? 0);
  } catch {
    return null;
  }
}
