// Commandes en direct : UN seul abonnement par appareil et par restaurant, partagé par tous les écrans
// (compteur, impression, tableau, suivi, dispatch…), au lieu d'un abonnement chacun.
//
// Deux façons de recevoir les changements, choisies toutes seules :
//  - « diffusion » : canal privé « commandes:<restaurant> » envoyé une fois par la base (docs/diffusion-commandes).
//    Utilisée si le magasin est inscrit (table diffusion_stores) et que l'appareil y a droit (badge, gérant…).
//  - « direct » (postgres_changes, comme avant) : sinon, ou si la diffusion décroche.
// À chaque passage de l'une à l'autre, les écrans reçoivent « RESYNC » et relisent leurs commandes :
// aucun changement n'est perdu pendant la bascule.
// Fichier identique dans la caisse, le KDS et l'écran d'appel.

import { supabase } from '@/lib/supabaseClient';

export type OrderChange = {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE' | 'RESYNC';
  new: any;
  old: any;
};
type Listener = (c: OrderChange) => void;

const FLAG_CHECK_MS = 5 * 60000;
const BROADCAST_JOIN_MS = 10000;

class Hub {
  listeners = new Set<Listener>();
  mode: 'none' | 'broadcast' | 'direct' = 'none';
  live = false;
  private bc: ReturnType<typeof supabase.channel> | null = null;
  private pg: ReturnType<typeof supabase.channel> | null = null;
  private flagTimer: ReturnType<typeof setInterval> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private wantBroadcast = false;
  private seq = 0;
  // Vrai après une coupure ou une bascule : à la prochaine connexion, les écrans relisent leurs commandes
  private needResync = false;

  constructor(public resto: string) {}

  private emit(c: OrderChange) {
    this.listeners.forEach(l => { try { l(c); } catch { /* un écran en erreur ne bloque pas les autres */ } });
  }

  private resync() { this.emit({ eventType: 'RESYNC', new: null, old: null }); }

  start() {
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    if (this.flagTimer) return;
    void this.checkFlag();
    this.flagTimer = setInterval(() => { void this.checkFlag(); }, FLAG_CHECK_MS);
  }

  /** Plus personne n'écoute : on ferme après un court délai (un écran qui se rouvre garde le même abonnement) */
  scheduleStop() {
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      if (this.listeners.size > 0) return;
      if (this.flagTimer) clearInterval(this.flagTimer);
      this.flagTimer = null;
      this.closeBroadcast();
      this.closeDirect();
      this.mode = 'none';
      this.live = false;
      hubs.delete(this.resto);
    }, 5000);
  }

  private async checkFlag() {
    let active = false;
    try {
      const { data, error } = await supabase.from('diffusion_stores').select('actif').eq('restaurant_id', this.resto).maybeSingle();
      active = !error && !!(data as any)?.actif;
    } catch { active = false; }
    this.wantBroadcast = active;
    if (active) {
      if (this.mode !== 'broadcast' && !this.bc) this.openBroadcast();
      if (this.mode !== 'broadcast') this.openDirect(); // en attendant que la diffusion réponde
    } else {
      if (this.bc) {
        if (this.mode === 'broadcast') { this.mode = 'none'; this.live = false; this.needResync = true; }
        this.closeBroadcast();
      }
      this.openDirect();
    }
  }

  private openDirect() {
    if (this.pg) return;
    const my = ++this.seq;
    this.pg = supabase
      .channel(`commandes_direct_${this.resto}_${my}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `restaurant_id=eq.${this.resto}` }, (p: any) => {
        if (this.mode !== 'direct' || p.eventType === 'DELETE') return;
        this.emit({ eventType: p.eventType, new: p.new, old: p.old });
      })
      // Supabase ne filtre pas les suppressions : reçues pour tous les restaurants (identifiant seul),
      // chaque écran ne garde que les siennes
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'orders' }, (p: any) => {
        if (this.mode !== 'direct') return;
        this.emit({ eventType: 'DELETE', new: {}, old: p.old || {} });
      })
      .subscribe((status: string) => {
        if (this.mode === 'broadcast') return;
        if (status === 'SUBSCRIBED') {
          this.mode = 'direct';
          this.live = true;
          if (this.needResync) { this.needResync = false; this.resync(); }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          if (this.live) this.needResync = true;
          this.live = false;
        }
      });
  }

  private closeDirect() {
    if (this.pg) { supabase.removeChannel(this.pg); this.pg = null; }
  }

  private openBroadcast() {
    if (this.bc) return;
    const channel = supabase.channel(`commandes:${this.resto}`, { config: { private: true } });
    this.bc = channel;
    let refusals = 0;
    channel.on('broadcast', { event: '*' }, (msg: any) => {
      if (this.mode !== 'broadcast') return;
      const p = msg?.payload?.record !== undefined || msg?.payload?.old_record !== undefined ? msg.payload : msg?.payload?.payload || msg?.payload || {};
      const op = String(p.operation || msg?.event || '').toUpperCase();
      if (op !== 'INSERT' && op !== 'UPDATE' && op !== 'DELETE') return;
      this.emit({ eventType: op as OrderChange['eventType'], new: p.record || {}, old: p.old_record || {} });
    });
    if (this.joinTimer) clearTimeout(this.joinTimer);
    // Pas de réponse : on reste (ou on revient) sur le direct
    this.joinTimer = setTimeout(() => { if (this.mode !== 'broadcast') this.fallbackToDirect(); }, BROADCAST_JOIN_MS);
    // Le badge doit être chargé avant d'entrer sur le canal privé (sinon premier refus)
    const join = () => channel.subscribe((status: string) => {
      if (this.bc !== channel) return;
      if (status === 'SUBSCRIBED') {
        if (this.joinTimer) { clearTimeout(this.joinTimer); this.joinTimer = null; }
        if (!this.wantBroadcast) return;
        const wasLive = this.live;
        this.mode = 'broadcast';
        this.live = true;
        this.closeDirect();
        // Bascule direct → diffusion (ou reconnexion) : on relit pour ne rien rater entre les deux
        if (wasLive || this.needResync) { this.needResync = false; this.resync(); }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        // Refus passager (jeton pas encore prêt) : le canal réessaie seul. Au 3e refus, on reste sur le direct
        // jusqu'à la prochaine vérification (5 min)
        refusals += 1;
        if (refusals >= 3 || this.mode === 'broadcast') this.fallbackToDirect();
      } else if (status === 'CLOSED') {
        this.fallbackToDirect();
      }
    });
    const realtime: any = (supabase as any).realtime;
    Promise.resolve(typeof realtime?.setAuth === 'function' ? realtime.setAuth() : null)
      .catch(() => null)
      .then(() => { if (this.bc === channel) join(); });
  }

  private fallbackToDirect() {
    this.closeBroadcast();
    if (this.mode === 'broadcast') { this.mode = 'none'; this.live = false; this.needResync = true; }
    this.openDirect();
  }

  private closeBroadcast() {
    if (this.joinTimer) { clearTimeout(this.joinTimer); this.joinTimer = null; }
    if (this.bc) { const c = this.bc; this.bc = null; supabase.removeChannel(c); }
  }
}

const hubs = new Map<string, Hub>();

/**
 * Écoute les commandes du restaurant. Renvoie la fonction pour arrêter.
 * Les écrans reçoivent INSERT / UPDATE / DELETE (avec new / old) et « RESYNC » (relire ses commandes).
 */
export const subscribeOrders = (restoId: string, listener: Listener): (() => void) => {
  if (!restoId || restoId === 'undefined' || restoId === 'null') return () => {};
  let hub = hubs.get(restoId);
  if (!hub) { hub = new Hub(restoId); hubs.set(restoId, hub); }
  hub.listeners.add(listener);
  hub.start();
  const h = hub;
  return () => {
    h.listeners.delete(listener);
    if (h.listeners.size === 0) h.scheduleStop();
  };
};

/** Le direct des commandes est-il connecté (diffusion ou direct) ? */
export const ordersLiveConnected = (restoId: string): boolean => !!hubs.get(restoId)?.live;

/** Mode utilisé (pour le diagnostic) */
export const ordersLiveMode = (restoId: string): string => hubs.get(restoId)?.mode || 'none';
