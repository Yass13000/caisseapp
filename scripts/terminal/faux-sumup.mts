// Faux SumUp et horloge accélérée, pour les essais. FICHIER IDENTIQUE dans la borne et la caisse. Rien n'est envoyé.

const memoire = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => memoire.get(k) ?? null, setItem: (k: string, v: string) => { memoire.set(k, String(v)); }, removeItem: (k: string) => { memoire.delete(k); },
};
(globalThis as any).window = Object.assign(globalThis, { location: { protocol: 'https:', hostname: 'essai.test', origin: 'https://essai.test' } });
(globalThis as any).addEventListener ??= () => {}; (globalThis as any).removeEventListener ??= () => {};

// Horloge : dès que plus rien ne se passe, on saute au prochain rendez-vous
let maintenant = 1_800_000_000_000, suite = 0;
const agenda = new Map<number, { a: number; f: () => void }>();
const vraiTour = setImmediate;
export const accelerer = () => {
  Date.now = () => maintenant;
  (globalThis as any).setTimeout = (f: () => void, ms = 0) => { agenda.set(++suite, { a: maintenant + ms, f }); return suite; };
  (globalThis as any).clearTimeout = (n: number) => { agenda.delete(n); };
};
/** Fait avancer le temps jusqu'à la fin de cette attente */
export const jusqua = async <T,>(p: Promise<T>): Promise<T> => {
  let fini = false;
  p.then(() => { fini = true; }, () => { fini = true; });
  for (let i = 0; i < 20_000 && !fini; i++) {
    for (let k = 0; k < 5; k++) await new Promise((r) => vraiTour(r));
    if (fini) break;
    const [n, r] = [...agenda].sort((x, y) => x[1].a - y[1].a || x[0] - y[0])[0] ?? [];
    if (n === undefined) throw new Error('attente sans fin');
    agenda.delete(n); maintenant = Math.max(maintenant, r!.a); r!.f();
  }
  return p;
};
export const plusTard = (ms: number, f: () => void) => { agenda.set(++suite, { a: maintenant + ms, f }); };

export type Etat = { result?: string; state?: string | null; online?: boolean; tx?: boolean; transaction_state?: string } | 'coupe';
/** Script du terminal : ce que répond SumUp selon le temps écoulé depuis l'envoi (ms) et l'annulation (ms, ou null) */
export type Script = { depart?: 'ok' | 'coupe' | 'occupe'; etat: (t: number, annule: number | null) => Etat; prend?: boolean };

export const sumup = { script: { etat: () => ({}) } as Script, envois: [] as any[], arrets: 0, debut: 0, arretA: 0 };
export const charger = (s: Script) => { sumup.script = s; sumup.envois = []; sumup.arrets = 0; sumup.debut = 0; sumup.arretA = 0; };

(globalThis as any).fetch = async (url: string, o: any) => {
  if (!String(url).endsWith('/api/sumup-readers')) throw new Error('hors essai');
  const q = JSON.parse(o.body);
  const rep = (status: number, body: any) => new Response(JSON.stringify(body), { status });
  if (q.action === 'checkout') {
    sumup.envois.push(q); sumup.debut = maintenant; sumup.arretA = 0;
    if (sumup.script.depart === 'coupe') throw new Error('coupure');
    if (sumup.script.depart === 'occupe') return rep(502, { error: 'Terminal occupé.' });
    return rep(200, { client_transaction_id: `tx-${sumup.envois.length}` });
  }
  if (q.action === 'terminate') { sumup.arrets++; sumup.arretA ||= maintenant; return rep(200, { success: true, accepted: sumup.script.prend !== false }); }
  if (q.action === 'status') {
    const e = sumup.script.etat(maintenant - sumup.debut, sumup.arretA ? maintenant - sumup.arretA : null);
    if (e === 'coupe') throw new Error('coupure');
    return rep(200, {
      result: e.result || 'pending', reader: { online: e.online !== false, state: e.state ?? null, battery: 80 },
      transaction: e.tx || (e.result && e.result !== 'pending') ? { code: 'TCODE', amount: 9.1, card_type: 'VISA', last4: '4242' } : null,
      ...(e.transaction_state ? { transaction_state: e.transaction_state } : {}),
    });
  }
  return rep(200, {});
};

const CARTE = 'WAITING_FOR_CARD';
/** Situations réelles, communes à la borne et à la caisse */
export const SITUATIONS: Record<string, Script & { annulerA?: number }> = {
  'carte acceptée': { etat: (t) => (t > 12_000 ? { result: 'successful' } : { state: CARTE, tx: t > 6000 }) },
  'carte refusée': { etat: (t) => (t > 12_000 ? { result: 'failed' } : { state: CARTE, tx: t > 6000 }) },
  'annulé et confirmé': { etat: (t, a) => (a !== null && a > 3000 ? { result: 'cancelled' } : { state: CARTE }), annulerA: 5000 },
  'payé pendant l’annulation': { etat: (t, a) => (a !== null && a > 3000 ? { result: 'successful' } : { state: CARTE, tx: a !== null }), annulerA: 5000 },
  'annulation sans réponse': { etat: () => ({ state: CARTE, tx: true }), annulerA: 5000 },
  'croix rouge, sans preuve': { etat: (t) => (t > 8000 ? { state: 'IDLE', transaction_state: 'inconnue' } : { state: CARTE }) },
  'terminal qui ne démarre pas': { etat: () => ({ state: null, transaction_state: 'absente' }) },
  'coupure pendant le paiement': { etat: (t) => (t > 6000 ? 'coupe' : { state: CARTE }) },
  'petite coupure puis accepté': { etat: (t) => (t > 6000 && t < 30_000 ? 'coupe' : t >= 30_000 ? { result: 'successful' } : { state: CARTE }) },
  'client très long': { etat: () => ({ state: CARTE, tx: true }) },
  'coupure à l’envoi': { depart: 'coupe', etat: () => ({}) },
  'terminal occupé': { depart: 'occupe', etat: () => ({}) },
};
