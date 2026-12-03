// Appareils autorisés par l'admin (triangle admin / caisse / borne). Fichier IDENTIQUE dans Caisse et Borne.
// La liste vient de la base (écrite seulement par un admin connecté) et reste sur l'appareil en cas de coupure.
import { supabase } from '@/lib/supabaseClient';
import { linkSupported, loadOrCreateKey, pubString } from '@/lib/kioskLink';

export interface TrustedDevice { id: string; type: 'pos' | 'kiosk'; name: string; pub: string }
export const LINK_KEY = 'kiosk_link_key';
const PUB = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
const cacheKey = (resto: string) => `device_trust_${resto}`;
const REFRESH_MIN_MS = 5000;
let lastFetch = 0;
let running: { resto: string; job: Promise<boolean> } | null = null;

export const trustedDevices = (resto: string | null | undefined, type: TrustedDevice['type']): TrustedDevice[] => {
  if (!resto) return [];
  try {
    const v = JSON.parse(localStorage.getItem(cacheKey(resto)) || '[]');
    return Array.isArray(v) ? v.filter((d) => d?.type === type && PUB.test(d.pub)) : [];
  } catch { return []; }
};

/** Relit la liste ; true si elle a changé. Coupure : la dernière liste connue reste valable. */
export const refreshTrust = async (resto: string | null | undefined, force = false): Promise<boolean> => {
  if (!resto) return false;
  if (running) {
    if (running.resto === resto) return running.job;
    await running.job; // restaurant changé : jamais la réponse de l'ancien
  }
  if (!force && Date.now() - lastFetch < REFRESH_MIN_MS) return false;
  lastFetch = Date.now();
  const job = (async () => {
    const { data, error } = await supabase.rpc('device_trust_list', { p_restaurant_id: resto });
    if (error || !Array.isArray(data)) return false;
    const next = JSON.stringify(data);
    if (localStorage.getItem(cacheKey(resto)) === next) return false;
    localStorage.setItem(cacheKey(resto), next);
    return true;
  })().catch(() => false).finally(() => { running = null; });
  running = { resto, job };
  return job;
};

/** Contenu du QR : le code d'association (s'il y en a un) et la clé publique de l'appareil */
export const deviceQrUrl = async (base: string, o: { type: 'pos' | 'kiosk'; id: string; name: string; code?: string; resto?: string | null }): Promise<string> => {
  const q = new URLSearchParams();
  if (o.code) q.set('code', o.code);
  q.set('type', o.type);
  // Clé impossible (vieux navigateur, stockage plein) : le QR associe quand même l'appareil, comme avant
  const key = linkSupported() ? await loadOrCreateKey(LINK_KEY).catch(() => null) : null;
  if (key) {
    q.set('d', o.id);
    q.set('n', o.name.slice(0, 40));
    q.set('k', pubString(key.pub));
    if (o.resto) q.set('r', o.resto);
  }
  return `${base.replace(/\/+$/, '')}/#/pair?${q.toString()}`;
};
