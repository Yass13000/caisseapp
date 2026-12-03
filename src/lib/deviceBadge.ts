// Badge automatique de l'appareil. Règle absolue : il ne doit JAMAIS empêcher une vente.
// Service absent, refus, coupure, jeton périmé : la requête part exactement comme avant.
// Fichier identique dans Borne, Caisse, KDS et ScreenCall.
type Saved = { id: string; secret: string; restaurant_id: string };
type Options = { app: 'borne' | 'caisse' | 'kds' | 'ecran'; supabaseUrl: string; anonKey: string; restaurantId: () => string | null | undefined };

const ENDPOINT = 'https://borne1313.vercel.app/api/device-badge';
const KEY = 'device_badge';
const RETRY_MS = 30 * 60 * 1000;

let options: Options | null = null;
let token: { value: string; restaurant_id: string; until: number } | null = null;
let nextTry = 0;
let running: Promise<void> | null = null;
let onToken: () => void = () => {};

const readSaved = (): Saved | null => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    return v?.id && v?.secret && v?.restaurant_id ? v : null;
  } catch { return null; }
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
  nextTry = Date.now() + RETRY_MS;
  try {
    const saved = readSaved();
    const mine = saved?.restaurant_id === restaurant_id ? saved : null;
    const { status, data } = mine
      ? await post({ action: 'renew', id: mine.id, secret: mine.secret })
      : await post({ action: 'enroll', app: options.app, restaurant_id });
    if (status === 403 && mine) { localStorage.removeItem(KEY); token = null; return; }
    if (status !== 200 || !data?.token || data.restaurant_id !== restaurant_id) return;
    if (!mine) localStorage.setItem(KEY, JSON.stringify({ id: data.id, secret: data.secret, restaurant_id }));
    // Durée comptée sur l'appareil : une horloge fausse ne gêne pas
    const life = Number(data.expires_in) * 1000;
    token = { value: data.token, restaurant_id, until: Date.now() + life * 0.9 };
    nextTry = Date.now() + life / 2;
    onToken();
  } catch { /* on réessaiera, sans rien bloquer */ }
};

const tick = () => {
  if (running || Date.now() < nextTry) return;
  running = refresh().finally(() => { running = null; });
};

const activeToken = (): string | null =>
  token && Date.now() < token.until && token.restaurant_id === options?.restaurantId() ? token.value : null;

/** Entoure le fetch de Supabase. Ne touche ni aux utilisateurs connectés, ni aux fichiers, ni au temps réel. */
export const badgeFetch = (o: Options, base: typeof fetch = (i, n) => fetch(i, n)): typeof fetch => {
  options = o;
  return async (input, init: RequestInit = {}) => {
    const badge = activeToken();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
    const headers = new Headers(init.headers);
    if (!badge || !url.startsWith(`${o.supabaseUrl}/rest/v1/`) || headers.get('Authorization') !== `Bearer ${o.anonKey}`) return base(input, init);
    headers.set('Authorization', `Bearer ${badge}`);
    const res = await base(input, { ...init, headers });
    if (res.status !== 401) return res;
    // PGRST30x = jeton invalide ou périmé. Un simple refus de droits (42501) est rendu tel quel.
    const code = await res.clone().json().then((b) => String(b?.code || ''), () => '');
    if (code && !code.startsWith('PGRST3')) return res;
    // Jeton refusé AVANT toute écriture : on l'oublie et la même requête repart comme avant
    token = null;
    nextTry = Date.now() + RETRY_MS;
    return base(input, init);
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
      const badge = activeToken();
      return badge && current === options?.anonKey ? badge : current;
    };
    onToken = () => { Promise.resolve(realtime.setAuth()).catch(() => {}); };
  } catch { /* temps réel inchangé */ }
};

/** Au démarrage de l'application : en arrière-plan, après l'affichage. */
export const startDeviceBadge = (): void => {
  if (typeof window === 'undefined') return;
  setTimeout(tick, 8000);
  setInterval(tick, 60000);
};
