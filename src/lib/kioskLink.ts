// Lien caisse ↔ borne (gestion à distance). Fichier IDENTIQUE dans Caisse et Borne.
//
// Transport : canal temps réel Supabase du restaurant. Il est public : tout ce qui compte est donc
// signé (ECDSA P-256), et rien de secret n'y circule.
//   • Association : la borne affiche un code de 8 chiffres (2 min, 5 essais). Il ne passe jamais
//     sur le réseau : il sert à prouver (HMAC) les clés publiques échangées, dans les deux sens.
//   • Ordre : signé par la caisse, pour UNE borne, sa session en cours et un numéro unique. Un ordre
//     recopié et renvoyé est refusé (l'heure des appareils, parfois fausse, n'intervient pas).
//   • Réponse : signée par la borne et liée à la question posée.
export const KIOSK_LINK_VERSION = 1;
export const kioskLinkChannel = (restaurantId: string) => `kiosk_link_${restaurantId}`;

export type KioskCommand =
  | 'pause' | 'resume' | 'reload' | 'refresh-app' | 'restart' | 'shutdown'
  | 'print-test' | 'flush-orders' | 'identify' | 'update' | 'diagnose';

/** Ordres qui couperaient un client : attendent que la borne soit libre */
export const DISRUPTIVE: KioskCommand[] = ['reload', 'refresh-app', 'restart', 'shutdown', 'update'];

export interface KioskState {
  id: string;
  name: string;
  session: string;
  version: string;
  platform: 'windows' | 'android' | 'web';
  paused: boolean;
  activity: 'libre' | 'client' | 'paiement' | 'reglages';
  pendingOrders: number;
  waiting: KioskCommand | null;
  /** Ce que l'application installée sait vraiment faire (ancien exe : ni relance, ni extinction) */
  can?: { restart: boolean; shutdown: boolean };
  /** Version affichée par rapport au site */
  update?: 'ok' | 'available' | 'running' | 'unknown';
  /** Non nul : la borne affiche un code d'association */
  pairing: string | null;
}

export type DiagTone = 'ok' | 'warn' | 'danger' | 'idle';
export interface DiagLine { label: string; value: string; tone: DiagTone }
export interface KioskAck { status: 'done' | 'waiting' | 'refused' | 'failed'; message?: string; diag?: DiagLine[] }

export interface LinkKey { pub: JsonWebKey; priv: JsonWebKey }
export interface Signed { p: string; s: string }

const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const ALGO = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };

export const linkSupported = () => typeof crypto !== 'undefined' && !!crypto.subtle;

export const randomId = (bytes = 12): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Clé publique réduite à l'essentiel, toujours écrite pareil */
export const pubString = (k: JsonWebKey) => `${k.x}.${k.y}`;
const pubFrom = (s: string): JsonWebKey => {
  const [x, y] = String(s).split('.');
  return { kty: 'EC', crv: 'P-256', x, y, ext: true };
};

/** Paire de clés de CET appareil (créée une fois, gardée dessus) */
const savedKey = (storageKey: string): LinkKey | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    return saved?.pub?.x && saved?.pub?.y && saved?.priv?.d ? saved : null;
  } catch { return null; }
};
// Une seule création à la fois : sinon le QR pourrait montrer une clé, et l'appareil en garder une autre
const creating = new Map<string, Promise<LinkKey>>();
export const loadOrCreateKey = (storageKey: string): Promise<LinkKey> => {
  const saved = savedKey(storageKey);
  if (saved) return Promise.resolve(saved);
  let job = creating.get(storageKey);
  if (!job) {
    job = createKey(storageKey).finally(() => creating.delete(storageKey));
    creating.set(storageKey, job);
  }
  return job;
};
const createKey = async (storageKey: string): Promise<LinkKey> => {
  const pair = await crypto.subtle.generateKey(ALGO, true, ['sign', 'verify']);
  const key = {
    pub: await crypto.subtle.exportKey('jwk', pair.publicKey),
    priv: await crypto.subtle.exportKey('jwk', pair.privateKey),
  };
  const other = savedKey(storageKey); // créée entre-temps par une autre fenêtre
  if (other) return other;
  localStorage.setItem(storageKey, JSON.stringify(key));
  return key;
};

export const sign = async (key: LinkKey, payload: unknown): Promise<Signed> => {
  const p = JSON.stringify(payload);
  const k = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: key.priv.x, y: key.priv.y, d: key.priv.d }, ALGO, false, ['sign']);
  return { p, s: b64(await crypto.subtle.sign(SIGN, k, enc.encode(p))) };
};

/** Contenu du message si la signature est bonne, sinon null */
export const open = async <T = any>(pub: string, msg: Signed | null | undefined): Promise<T | null> => {
  try {
    if (!msg || typeof msg.p !== 'string' || typeof msg.s !== 'string' || msg.p.length > 20000) return null;
    const k = await crypto.subtle.importKey('jwk', pubFrom(pub), ALGO, false, ['verify']);
    return (await crypto.subtle.verify(SIGN, k, unb64(msg.s), enc.encode(msg.p))) ? JSON.parse(msg.p) : null;
  } catch {
    return null;
  }
};

// ── Code d'association ──
// Chiffres seulement (pavé tactile de la caisse). Usage unique, 2 minutes, 5 essais, et chaque essai
// hors ligne coûte 150 000 tours : trop lent pour retrouver le code avant qu'il ne serve plus.
const ALPHABET = '0123456789';
export const PAIR_CODE_LENGTH = 8;
export const PAIR_MS = 120000;
export const PAIR_TRIES = 5;

export const newPairCode = (): string => {
  let out = '';
  while (out.length < PAIR_CODE_LENGTH) {
    const v = crypto.getRandomValues(new Uint8Array(1))[0];
    if (v < 250) out += ALPHABET[v % 10]; // 250 = 25 × 10 : tirage équitable
  }
  return out;
};
export const cleanCode = (s: string) => String(s || '').replace(/\D/g, '').slice(0, PAIR_CODE_LENGTH);

/** Preuve de connaissance du code, liée à tout ce qui est échangé */
export const pairProof = async (code: string, challenge: string, parts: string[]): Promise<string> => {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(challenge), iterations: 150000 },
    base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'],
  );
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(JSON.stringify(parts))));
};
export const sameText = (a: string, b: string): boolean => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
