// Copie de secours de la carte : la dernière réponse de chaque lecture du menu (carte, options, couleurs, nom) est
// gardée sur la caisse et resservie quand internet est coupé. Pour toutes les caisses, mode hybride ou non : rallumée
// pendant une coupure, une caisse sans copie s'ouvrait vide et sans les couleurs du restaurant.
// Jamais utilisée quand la base répond. La borne a le même fichier (src/lib/relais/carteSecours.ts), limité au mode hybride.

const TABLES = new Set([
  'product', 'categories', 'subcategories', 'product_variants', 'product_option_groups', 'sub_option_groups',
  'product_ingredients', 'restaurant_icons', 'restaurant_images', 'opening_hours', 'restaurants',
  'options', 'option_groups', 'option_group_links', 'sub_option_choices', 'order_type', 'payment_settings', 'delivery_zones',
]);
const ATTENTE_MS = 4000;
const SONDE_MS = 10000;
const GARDE_MS = 30 * 24 * 3600 * 1000; // comme les photos
const REDIRE_MS = 5 * 60 * 1000;

type Copie = { cle: string; table: string; at: number; corps: string; type: string };

/** Mode hybride allumé sur cette caisse */
export const secoursActif = (): boolean => {
  try {
    const api = (window as any).electronAPI;
    return !!api?.relais && String(api.getSetting('relais_actif', 'false')) === 'true';
  } catch { return false; }
};

let base: Promise<IDBDatabase> | null = null;
const ouvrir = () => base || (base = new Promise<IDBDatabase>((ok, non) => {
  const r = indexedDB.open('borne-secours', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('copies', { keyPath: 'cle' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { base = null; non(r.error); };
}));
const operation = async <T,>(mode: IDBTransactionMode, faire: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
  const db = await ouvrir();
  return new Promise<T>((ok, non) => {
    const r = faire(db.transaction('copies', mode).objectStore('copies'));
    r.onsuccess = () => ok(r.result);
    r.onerror = () => non(r.error);
  });
};

// Une écriture à la fois
let file: Promise<unknown> = Promise.resolve();
const aLaSuite = (f: () => Promise<unknown>) => { file = file.then(f).catch(() => { /* la copie est un plus */ }); return file; };

let menage = false;
const garder = (c: Copie) => aLaSuite(async () => {
  await operation('readwrite', (s) => s.put(c));
  if (menage) return;
  menage = true;
  for (const x of await operation<Copie[]>('readonly', (s) => s.getAll())) {
    if (Date.now() - x.at > GARDE_MS) await operation('readwrite', (s) => s.delete(x.cle));
  }
});
const relire = async (cle: string): Promise<Response | null> => {
  try {
    await file;
    const c = await operation<Copie | undefined>('readonly', (s) => s.get(cle));
    if (!c || Date.now() - c.at > GARDE_MS) return null;
    return new Response(c.corps, { status: 200, headers: { 'Content-Type': c.type, 'X-Copie-Secours': '1' } });
  } catch { return null; }
};

// Panne constatée : la copie est servie tout de suite, sans refaire patienter à chaque écran. La base est
// réessayée en silence toutes les 10 s ; dès qu'elle répond, les lectures repassent en direct.
let panne = false;
/** La carte affichée vient de la copie gardée : la base ne répond pas en ce moment */
export const carteEnPanne = (): boolean => panne;
/** La base répond de nouveau après une copie servie : l'écran relit la carte. Au plus toutes les 5 min (connexion lente) */
export const CARTE_A_RELIRE = 'carte_a_relire';
let redite = 0;
let prevue: ReturnType<typeof setTimeout> | undefined;
const finPanne = () => {
  if (!panne) return;
  panne = false;
  if (prevue) return;
  prevue = setTimeout(() => { prevue = undefined; redite = Date.now(); window.dispatchEvent(new Event(CARTE_A_RELIRE)); }, Math.max(1000, redite + REDIRE_MS - Date.now()));
};
const surveiller = (sonder: () => Promise<Response>) => {
  if (panne) return;
  panne = true;
  const t = setInterval(async () => {
    try { if (panne && (await sonder()).status < 500) finPanne(); } catch { /* toujours coupée */ }
    if (!panne) clearInterval(t);
  }, SONDE_MS);
};

// Lectures de la carte faites depuis l'ouverture, refaites une fois quand le mode hybride s'allume (copies à jour).
const MAX_VUES = 200;
const vues = new Map<string, () => Promise<Response>>();
const retenir = (cle: string, lire: () => Promise<Response>) => {
  vues.delete(cle);
  vues.set(cle, lire);
  if (vues.size > MAX_VUES) vues.delete(vues.keys().next().value as string);
};
let refait: Promise<void> | null = null;
export const refaireCopies = (): Promise<void> => {
  refait = refait || (async () => {
    for (const lire of [...vues.values()]) { try { await lire(); } catch { /* relue à la prochaine ouverture */ } }
  })().finally(() => { refait = null; });
  return refait;
};

export const secoursFetch = (o: { supabaseUrl: string }, next: typeof fetch): typeof fetch => {
  const lire: typeof fetch = async (input, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const prefixe = `${o.supabaseUrl}/rest/v1/`;
    if (!url?.startsWith(prefixe)) return next(input, init);
    const [table, question = ''] = url.slice(prefixe.length).split('?');
    const methode = String(init.method || (input as Request).method || 'GET').toUpperCase();
    // « select=id » : test de connexion, il doit échouer pour de vrai.
    // « select=is_available… » : mise à jour des ruptures. Une vieille réponse remettrait en vente un produit épuisé.
    if (methode !== 'GET' || !TABLES.has(table) || question.startsWith('select=is_available') || question.startsWith('select=id&')
      || (table === 'restaurants' && !/(^|&)id=eq\./.test(question))) return next(input, init);

    const accept = new Headers(init.headers).get('Accept') || '';
    const cle = `${accept}|${url}`;
    if (typeof input === 'string' || input instanceof URL) { const { signal: _, ...reste } = init; retenir(cle, () => lire(url, reste)); }
    const enLigne = next(input, init).then((res) => {
      if (res.status >= 500) throw Object.assign(new Error(`Serveur ${res.status}`), { res });
      finPanne();
      if (res.ok) {
        const copie = res.clone();
        void copie.text().then((corps) => garder({ cle, table, at: Date.now(), corps, type: res.headers.get('Content-Type') || 'application/json' })).catch(() => { /* réponse coupée */ });
      }
      return res;
    });
    enLigne.catch(() => { /* repris plus bas, ou déjà remplacé par la copie */ });

    const directe = () => enLigne.catch((e) => { if (e?.res) return e.res as Response; throw e; });
    if (panne) return (await relire(cle)) || directe();

    let delai: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([enLigne, new Promise<never>((_, non) => { delai = setTimeout(() => non(new Error('délai')), ATTENTE_MS); })]);
    } catch (e) {
      if (init.signal?.aborted) throw e;
      const copie = await relire(cle);
      if (!copie) return directe();
      surveiller(() => next(`${prefixe}restaurants?select=id&limit=1`, { method: 'HEAD', cache: 'no-store', headers: init.headers }));
      return copie;
    } finally { clearTimeout(delai); }
  };
  return lire;
};
