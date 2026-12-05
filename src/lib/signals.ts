// Signaux entre les appareils d'un restaurant : « menu changé », « livreurs changés », « impression ratée ».
//
// Un simple message sur le canal privé « signaux:<restaurant> » : la base ne fait aucun travail.
// Il comble les petits délais des économies (cache du menu, relectures espacées) sans les annuler.
// Seuls les appareils badgés du restaurant, ses gérants et livreurs peuvent l'écouter ou y écrire
// (même règle que les badges). Un appareil sans droit ne fait rien de plus qu'avant.
// Fichier identique dans la caisse, la borne et l'appli client.

import { supabase } from '@/lib/supabaseClient';
import { menuChangedHere, setMenuWriteListener } from '@/lib/menuCacheFetch';

export type SignalKind = 'menu' | 'livreurs' | 'impression';
type Listener = (kind: SignalKind, payload: Record<string, unknown>) => void;

const KINDS = new Set<string>(['menu', 'livreurs', 'impression']);
const RETRY_AFTER_REFUSAL_MS = 10 * 60000;

const listeners = new Set<Listener>();
let channel: ReturnType<typeof supabase.channel> | null = null;
let channelResto: string | null = null;
let ready = false;
let refusals = 0;
let pausedUntil = 0;
const pending: { kind: SignalKind; payload: Record<string, unknown> }[] = [];

const close = () => {
  if (channel) { const c = channel; channel = null; supabase.removeChannel(c); }
  ready = false;
};

const open = (resto: string) => {
  close();
  channelResto = resto;
  refusals = 0;
  const c = supabase.channel(`signaux:${resto}`, { config: { private: true, broadcast: { self: false } } });
  channel = c;
  c.on('broadcast', { event: '*' }, (msg: any) => {
    const kind = String(msg?.event || '');
    if (!KINDS.has(kind)) return;
    // Menu modifié ailleurs : cet appareil relit le menu en direct un moment (sans passer par le cache)
    if (kind === 'menu') menuChangedHere();
    listeners.forEach(l => { try { l(kind as SignalKind, msg?.payload || {}); } catch { /* un écran en erreur ne bloque pas les autres */ } });
  });
  const join = () => c.subscribe((status: string) => {
    if (channel !== c) return;
    if (status === 'SUBSCRIBED') {
      ready = true;
      refusals = 0;
      while (pending.length) { const p = pending.shift()!; void c.send({ type: 'broadcast', event: p.kind, payload: p.payload }); }
    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      ready = false;
      // Pas de droit (appareil non badgé) : on arrête d'insister pour 10 minutes
      refusals += 1;
      if (refusals >= 3) { close(); pausedUntil = Date.now() + RETRY_AFTER_REFUSAL_MS; }
    } else if (status === 'CLOSED') {
      ready = false;
    }
  });
  const realtime: any = (supabase as any).realtime;
  Promise.resolve(typeof realtime?.setAuth === 'function' ? realtime.setAuth() : null)
    .catch(() => null)
    .then(() => { if (channel === c) join(); });
};

/** Branche cet appareil sur les signaux de son restaurant (sans effet si déjà fait) */
export const startSignals = (restoId: string | null | undefined) => {
  if (!restoId || restoId === 'undefined' || restoId === 'null') return;
  if (channel && channelResto === restoId) return;
  if (!channel && channelResto === restoId && Date.now() < pausedUntil) return;
  open(restoId);
};

/** Prévient les autres appareils du restaurant */
export const sendSignal = (kind: SignalKind, payload: Record<string, unknown> = {}) => {
  if (!channel) return;
  if (!ready) {
    // Envoyé dès que le canal est prêt (les plus anciens sont abandonnés au-delà de 5)
    pending.push({ kind, payload });
    if (pending.length > 5) pending.shift();
    return;
  }
  void channel.send({ type: 'broadcast', event: kind, payload });
};

/** Écoute les signaux reçus ; renvoie la fonction pour arrêter */
export const onSignal = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

// Toute modification du menu faite depuis cet appareil (rupture, prix, produit…) prévient les autres
setMenuWriteListener(() => sendSignal('menu'));
