// Lectures du MENU par le relais avec cache (borne1313/api/menu-cache), au lieu de Supabase.
//
// Même requête, même réponse : seulement l'endroit où elle est lue change. Le menu d'un restaurant
// est ainsi lu une fois toutes les 2 minutes pour tous ses appareils au lieu d'une fois par appareil.
// Sûretés :
//  - seulement la lecture des tables du menu, sans compte connecté (clé publique) ;
//  - un appareil qui vient de modifier le menu (rupture, stock) relit en direct pendant 2 minutes ;
//  - relais muet ou en erreur : lecture directe dans Supabase, comme avant (et relais mis de côté 5 min).
// Fichier identique dans la caisse, la borne et l'appli client.

const RELAY = 'https://borne1313.vercel.app/api/menu-cache';

const MENU_TABLES = new Set([
  'product', 'categories', 'sub_option_groups', 'sub_option_choices', 'option_groups', 'options',
  'option_group_links', 'product_option_groups', 'product_ingredients', 'global_ingredients',
  'product_variants', 'restaurant_icons', 'restaurant_images', 'upsell_rules', 'subcategories', 'opening_hours',
]);

const FRESH_AFTER_WRITE_MS = 2 * 60000;
const RELAY_PAUSE_MS = 5 * 60000;
const RELAY_TIMEOUT_MS = 3000;

let lastMenuWrite = 0;
let relayPausedUntil = 0;

/** À appeler quand on veut le menu tout frais sur cet appareil (ex. après un réglage) */
export const menuChangedHere = () => { lastMenuWrite = Date.now(); };

// Prévenu après chaque modification du menu réussie depuis cet appareil (signal aux autres appareils)
let onMenuWrite: ((table: string) => void) | null = null;
export const setMenuWriteListener = (fn: ((table: string) => void) | null) => { onMenuWrite = fn; };

export const menuCacheFetch = (
  o: { supabaseUrl: string; anonKey: string },
  next: typeof fetch,
): typeof fetch => async (input, init: RequestInit = {}) => {
  try {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const prefix = `${o.supabaseUrl}/rest/v1/`;
    if (!url || !url.startsWith(prefix)) return next(input, init);
    const table = url.slice(prefix.length).split('?')[0];
    if (!table || !MENU_TABLES.has(table)) return next(input, init);

    const method = String(init.method || (typeof input !== 'string' && !(input instanceof URL) ? (input as Request).method : 'GET')).toUpperCase();
    if (method !== 'GET') {
      // Modification du menu depuis cet appareil : il relit en direct un moment, et prévient les autres
      lastMenuWrite = Date.now();
      const res = await next(input, init);
      if (res.ok && method !== 'HEAD') { try { onMenuWrite?.(table); } catch { /* sans effet sur la modification */ } }
      return res;
    }

    const h = new Headers(init.headers);
    if (h.get('Authorization') !== `Bearer ${o.anonKey}`) return next(input, init); // compte connecté
    if (h.get('Prefer') || h.get('Range')) return next(input, init);
    const accept = (h.get('Accept') || 'application/json').toLowerCase();
    const single = accept === 'application/vnd.pgrst.object+json';
    if (!single && accept !== 'application/json' && accept !== '*/*') return next(input, init);
    const now = Date.now();
    if (now - lastMenuWrite < FRESH_AFTER_WRITE_MS || now < relayPausedUntil) return next(input, init);
    if (init.signal?.aborted) return next(input, init);

    const path = url.slice(o.supabaseUrl.length);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), RELAY_TIMEOUT_MS);
    const onAbort = () => ctrl.abort();
    init.signal?.addEventListener?.('abort', onAbort);
    try {
      const res = await fetch(`${RELAY}?u=${encodeURIComponent(path)}${single ? '&o=1' : ''}`, { signal: ctrl.signal });
      // Réponse de Supabase relayée (y compris « aucune ligne ») : rendue telle quelle
      if (res.headers.get('X-Menu-Cache') === '1' && res.status < 500 && res.status !== 400 && res.status !== 405) return res;
    } catch { /* relais injoignable : lecture directe */ }
    finally {
      clearTimeout(timer);
      init.signal?.removeEventListener?.('abort', onAbort);
    }
    if (init.signal?.aborted) return next(input, init);
    relayPausedUntil = Date.now() + RELAY_PAUSE_MS;
    return next(input, init);
  } catch {
    return next(input, init);
  }
};
