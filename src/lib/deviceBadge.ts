// Badge automatique de l'appareil. Règle absolue : il ne doit JAMAIS empêcher une vente.
// Service absent, refus, coupure : la requête part exactement comme avant.
// Un appareil sans badge (magasin non inscrit) n'attend rien et n'envoie rien de différent.
// Fichier identique dans Borne, Caisse, KDS, ScreenCall et l'application client.
type Saved = { id: string; secret: string; restaurant_id: string; token?: string; until?: number };
type Options = {
  app: 'borne' | 'caisse' | 'kds' | 'ecran' | 'client';
  supabaseUrl: string;
  anonKey: string;
  restaurantId: () => string | null | undefined;
};

const ENDPOINT = 'https://borne1313.vercel.app/api/device-badge';
const KEY = 'device_badge';
const RETRY_MS = 30 * 60 * 1000;      // magasin non inscrit ou service absent
const RETRY_SAVED_MS = 60 * 1000;     // appareil déjà badgé : on réessaie vite
const RENEW_MS = 12 * 60 * 60 * 1000;
const WAIT_MS = 4000;

let options: Options | null = null;
let nextTry = 0;
let running: Promise<void> | null = null;
let onToken: () => void = () => {};

const read = (): Saved | null => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v?.id && v?.secret && v?.restaurant_id ? v : null;
  } catch { return null; }
};

let saved: Saved | null = read();
const write = (v: Saved | null): void => {
  saved = v;
  try {
    if (v) localStorage.setItem(KEY, JSON.stringify(v));
    else localStorage.removeItem(KEY);
  } catch { /* gardé en mémoire seulement */ }
};

/** Badge de CET appareil pour le magasin actuel (aucun appel si l'appareil n'a jamais eu de badge). */
const mine = (): Saved | null => (saved && saved.restaurant_id === options?.restaurantId() ? saved : null);
const activeToken = (): string | null => {
  if (!saved) return null;
  const m = mine();
  return m?.token && Date.now() < (m.until || 0) ? m.token : null;
};

const post = async (body: unknown): Promise<{ status: number; data: any }> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
    return { status: r.status, data: await r.json().catch(() => null) };
  } finally { clearTimeout(timer); }
};

const refresh = async (): Promise<void> => {
  const restaurant_id = options?.restaurantId();
  if (!options || !restaurant_id) return;
  const m = mine();
  nextTry = Date.now() + (m ? RETRY_SAVED_MS : RETRY_MS);
  try {
    const hadToken = Boolean(activeToken());
    const { status, data } = m
      ? await post({ action: 'renew', id: m.id, secret: m.secret, restaurant_id })
      : await post({ action: 'enroll', app: options.app, restaurant_id });
    if (status === 403 && m) { write(null); nextTry = 0; return; }
    if (status !== 200 || typeof data?.token !== 'string' || data.restaurant_id !== restaurant_id) return;
    if (options.restaurantId() !== restaurant_id) return;
    const life = Number(data.expires_in) * 1000;
    if (!(life > 0)) return;
    const base = m || { id: String(data.id), secret: String(data.secret), restaurant_id };
    // Durée comptée sur l'appareil : une horloge fausse ne gêne pas
    write({ id: base.id, secret: base.secret, restaurant_id, token: data.token, until: Date.now() + life * 0.9 });
    nextTry = Date.now() + Math.min(RENEW_MS, life / 2);
    onToken();
    // Premier badge obtenu : les écrans relisent leurs données (même signal qu'un retour d'internet)
    if (!hadToken && options.app !== 'client' && typeof window !== 'undefined') window.dispatchEvent(new Event('online'));
  } catch { /* on réessaiera, sans rien bloquer */ }
};

// Magasin changé (appareil réappairé) : le badge du nouveau magasin est demandé tout de suite
let lastResto: string | null | undefined;
const tick = (): void => {
  const resto = options?.restaurantId();
  if (resto && lastResto !== undefined && resto !== lastResto) nextTry = 0;
  lastResto = resto;
  if (running || Date.now() < nextTry) return;
  running = refresh().finally(() => { running = null; });
};

/** Appareil badgé dont le jeton manque : on le redemande, sans jamais attendre plus de 4 secondes. */
const recover = async (): Promise<string | null> => {
  tick();
  if (running) await Promise.race([running, new Promise<void>((r) => setTimeout(r, WAIT_MS))]);
  return activeToken();
};

/**
 * Jeton de cet appareil pour nos propres serveurs (terminaux de paiement). null : pas de badge, sans attendre.
 * Fonction présente dans Borne et Caisse seulement : les autres applications n'ont pas de terminal.
 */
export const deviceToken = async (): Promise<string | null> => (mine() ? activeToken() || (await recover()) : null);

/** Entoure le fetch de Supabase. Ne touche ni aux utilisateurs connectés, ni aux fichiers. */
export const badgeFetch = (o: Options, base: typeof fetch = (i, n) => fetch(i, n)): typeof fetch => {
  options = o;
  return async (input, init: RequestInit = {}) => {
    if (!mine()) return base(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
    const headers = new Headers(init.headers);
    // Tables et fichiers (envoi des visuels) : le stockage refuse aussi un appareil sans badge
    const api = url.startsWith(`${o.supabaseUrl}/rest/v1/`) || url.startsWith(`${o.supabaseUrl}/storage/v1/`);
    if (!api || headers.get('Authorization') !== `Bearer ${o.anonKey}`) return base(input, init);
    const badge = activeToken() || (await recover());
    if (!badge) return base(input, init);
    const send = (t: string) => {
      const h = new Headers(init.headers);
      h.set('Authorization', `Bearer ${t}`);
      return base(input, { ...init, headers: h });
    };
    const res = await send(badge);
    if (res.status !== 401) return res;
    // PGRST30x = jeton invalide ou périmé. Un simple refus de droits (42501) est rendu tel quel.
    const code = await res.clone().json().then((b) => String(b?.code || ''), () => '');
    if (code && !code.startsWith('PGRST3')) return res;
    // Jeton refusé AVANT toute écriture : nouveau jeton, sinon la même requête repart comme avant
    const m = mine();
    if (m && m.token === badge) { write({ id: m.id, secret: m.secret, restaurant_id: m.restaurant_id }); nextTry = 0; }
    const fresh = await recover();
    return fresh ? send(fresh) : base(input, init);
  };
};

/**
 * Temps réel : le badge remplace la clé publique quand il est valable, sinon rien ne change.
 * Un client connecté garde toujours son propre jeton.
 */
export const attachBadgeRealtime = (client: { realtime: any }): void => {
  try {
    const realtime = client.realtime;
    const before: (() => Promise<string | null>) | null = realtime.accessToken;
    if (typeof before !== 'function') return;
    realtime.accessToken = async () => {
      const current = await before();
      if (current !== options?.anonKey || !mine()) return current;
      return activeToken() || (await recover()) || current;
    };
    onToken = () => { Promise.resolve(realtime.setAuth()).catch(() => {}); };
    if (activeToken()) onToken();
  } catch { /* temps réel inchangé */ }
};

/** Au démarrage : tout de suite si l'appareil a déjà un badge, sinon après l'affichage. */
export const startDeviceBadge = (): void => {
  if (typeof window === 'undefined') return;
  if (saved) tick();
  else setTimeout(tick, options?.app === 'client' ? 1500 : 8000);
  setInterval(tick, 60000);
};

/** Téléphone sans compte : identifiant recopié par le serveur lors d'un paiement en ligne. */
export const guestId = (): string | null => (activeToken() ? mine()?.id || null : null);
