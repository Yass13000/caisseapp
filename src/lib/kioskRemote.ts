// Côté CAISSE : bornes du restaurant (état, association, ordres signés). Protocole : kioskLink.ts.
// Le canal n'est ouvert que pendant l'affichage de la page Bornes.
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { newDeviceId } from '@/lib/devicePresence';
import {
  KIOSK_LINK_VERSION, kioskLinkChannel, linkSupported, loadOrCreateKey, open, pairProof, pubString, randomId, sameText, sign,
  type KioskAck, type KioskCommand, type KioskState, type LinkKey,
} from '@/lib/kioskLink';
import { LINK_KEY as KEY, refreshTrust, trustedDevices } from '@/lib/deviceTrust';

/** Site d'administration qui lit les QR des appareils (une seule adresse pour toute la caisse) */
export const ADMIN_URL = 'https://borne1313.vercel.app';

const PAIRED = 'kiosk_link_kiosks';
const ASK_MS = 8000;
const OFFLINE_MS = 22000;
const TRUST_MS = 60000;
// Un canal en cours de fermeture ne peut pas être rouvert : la page attend qu'il soit fermé
let closing: Promise<unknown> = Promise.resolve();

export interface PairedKiosk { id: string; name: string; pub: string; resto: string; seen: number; admin?: boolean; /** associée par code : la borne connaît déjà cette caisse */ code?: boolean }
export interface KioskView {
  id: string;
  name: string;
  paired: boolean;
  /** La borne accepte les ordres de CETTE caisse */
  allowed: boolean;
  /** Autorisée par l'admin : se retire dans l'admin */
  admin: boolean;
  online: boolean;
  seen: number;
  state: KioskState | null;
}

const readPaired = (): PairedKiosk[] => {
  try { const v = JSON.parse(localStorage.getItem(PAIRED) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
};
const writePaired = (v: PairedKiosk[]) => localStorage.setItem(PAIRED, JSON.stringify(v));
/** Bornes reconnues : autorisées par l'admin (prioritaires), puis associées par code sur cette caisse */
export const pairedKiosks = (resto: string | null): PairedKiosk[] => {
  const local = readPaired().filter((k) => k.resto === resto);
  const admin = trustedDevices(resto, 'kiosk').map((d) => {
    const l = local.find((k) => k.id === d.id);
    return { id: d.id, name: l?.name || d.name || 'Borne', pub: d.pub, resto: resto!, seen: l?.seen || 0, admin: true, code: l?.code };
  });
  return [...admin, ...local.filter((k) => (k.code || !k.admin) && !admin.some((a) => a.id === k.id))];
};

export const tillId = (): string => {
  let id = localStorage.getItem('pos_device_id');
  if (!id) { id = newDeviceId(); localStorage.setItem('pos_device_id', id); }
  return id;
};

/** Nom donné à l'ajout dans « Écrans » ; sinon un nom tiré de l'identifiant */
export const garderNom = (nom?: string | null) => { if (nom?.trim()) localStorage.setItem('pos_nom', nom.trim()); };
export const tillName = () => localStorage.getItem('pos_nom') || `Caisse ${tillId().replace(/[^a-z0-9]/gi, '').slice(-4).toUpperCase()}`;

const goodState = (s: any): s is KioskState =>
  !!s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.session === 'string' && s.id.length < 80 && s.name.length < 60;

export const useKiosks = (resto: string | null) => {
  const [paired, setPaired] = useState<PairedKiosk[]>(() => pairedKiosks(resto));
  const [live, setLive] = useState<Record<string, { state: KioskState; at: number; trusted: boolean }>>({});
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(Date.now());
  const channelRef = useRef<any>(null);
  const keyRef = useRef<LinkKey | null>(null);
  const asks = useRef<string[]>([]);
  const acks = useRef(new Map<string, { kiosk: string; done: (a: KioskAck) => void }>());
  const pairWait = useRef<null | { kiosk: string; done: (p: any) => void }>(null);
  const liveRef = useRef(live);
  liveRef.current = live;

  const savePaired = useCallback((next: PairedKiosk[]) => {
    writePaired([...readPaired().filter((k) => k.resto !== resto), ...next]);
    setPaired(next);
  }, [resto]);

  const post = useCallback((event: string, payload: unknown) => {
    void channelRef.current?.send({ type: 'broadcast', event, payload });
  }, []);

  const reloadTrust = useCallback(async (force = false) => {
    if (await refreshTrust(resto, force)) setPaired(pairedKiosks(resto));
  }, [resto]);

  const ask = useCallback(() => {
    const nonce = randomId();
    asks.current = [...asks.current.slice(-5), nonce];
    post('ask', { nonce });
  }, [post]);

  useEffect(() => {
    if (!resto || !linkSupported()) return;
    let alive = true;
    setPaired(pairedKiosks(resto));
    setLive({});
    void reloadTrust(true);

    const keep = (state: KioskState, trusted: boolean) => {
      if (!alive) return;
      setLive((l) => {
        // Une borne associée ne peut pas être remplacée par un message non signé
        if (!trusted && l[state.id]?.trusted && Date.now() - l[state.id].at < OFFLINE_MS) return l;
        if (!l[state.id] && Object.keys(l).length >= 40) return l;
        return { ...l, [state.id]: { state, at: Date.now(), trusted } };
      });
    };

    let channel: any = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = (key: LinkKey) => {
    channel = supabase.channel(kioskLinkChannel(resto), { config: { broadcast: { self: false } } });
    channelRef.current = channel;

    channel.on('broadcast', { event: 'state' }, async ({ payload }: any) => {
      if (typeof payload?.id !== 'string') return;
      const known = pairedKiosks(resto).find((k) => k.id === payload.id);
      let body: any = null;
      if (known) body = await open(known.pub, payload.msg);
      else { try { body = JSON.parse(payload.msg?.p); } catch { body = null; } }
      if (!body || body.t !== 'state' || body.resto !== resto || !goodState(body.state) || body.state.id !== payload.id) return;
      // Réponse à une question récente de CETTE caisse (sinon : ancienne réponse recopiée, ou autre caisse)
      if (!asks.current.includes(body.ask)) return;
      keep(body.state, !!known);
    });

    channel.on('broadcast', { event: 'ack' }, async ({ payload }: any) => {
      if (payload?.till !== tillId()) return;
      const known = pairedKiosks(resto).find((k) => k.id === payload.kiosk);
      const body: any = known ? await open(known.pub, payload.msg) : null;
      if (!body || body.t !== 'ack' || body.resto !== resto) return;
      const w = acks.current.get(body.nonce);
      if (!w || w.kiosk !== payload.kiosk) return;
      acks.current.delete(body.nonce);
      if (goodState(body.state) && body.state.id === payload.kiosk) keep(body.state, true);
      w.done(body.ack);
    });

    // L'admin vient d'autoriser ou de retirer un appareil : on relit la liste (le signal ne contient rien)
    channel.on('broadcast', { event: 'trust' }, () => { void reloadTrust(); });

    channel.on('broadcast', { event: 'pair-result' }, ({ payload }: any) => {
      if (payload?.till === tillId() && pairWait.current?.kiosk === payload.kiosk) pairWait.current?.done(payload);
    });

      keyRef.current = key;
      let lastTrust = Date.now();
      channel.subscribe((status: string) => {
        if (!alive) return;
        setConnected(status === 'SUBSCRIBED');
        if (status === 'SUBSCRIBED') ask();
      });
      timer = setInterval(() => {
        setNow(Date.now());
        if (document.visibilityState === 'visible') { ask(); if (Date.now() - lastTrust > TRUST_MS) { lastTrust = Date.now(); void reloadTrust(true); } }
      }, ASK_MS);
    };
    void Promise.all([loadOrCreateKey(KEY), closing]).then(([key]) => { if (alive) start(key); }).catch(() => { /* page inerte, la caisse continue */ });
    const pending = acks.current;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
      channelRef.current = null;
      pending.forEach((w) => w.done({ status: 'failed', message: 'Page fermée' }));
      pending.clear();
      if (channel) closing = Promise.race([supabase.removeChannel(channel), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
    };
  }, [resto, ask, reloadTrust]);

  // Dernier passage des bornes associées (affiché quand elles sont hors ligne)
  useEffect(() => {
    let dirty = false;
    const next = paired.map((k) => {
      const l = live[k.id];
      if (!l?.trusted || (l.at - k.seen < 30000 && l.state.name === k.name)) return k;
      dirty = true;
      return { ...k, seen: l.at, name: l.state.name };
    });
    if (dirty) savePaired(next);
  }, [live, paired, savePaired]);

  /** La borne est-elle revenue avec une nouvelle session ? (redémarrage ou rechargement réel) */
  const waitRestart = useCallback(async (id: string, oldSession: string, ms = 90000): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end && channelRef.current) {
      await new Promise((r) => setTimeout(r, 2500));
      ask();
      const l = liveRef.current[id];
      if (l?.trusted && l.state.session !== oldSession) return true;
    }
    return false;
  }, [ask]);

  const send = useCallback(async (id: string, cmd: KioskCommand): Promise<KioskAck> => {
    const key = keyRef.current;
    const l = liveRef.current[id];
    if (!resto || !key || !channelRef.current) return { status: 'failed', message: 'Pas de connexion' };
    if (!l?.trusted) return { status: 'failed', message: 'Borne hors ligne' };
    const known = pairedKiosks(resto).find((k) => k.id === id);
    if (known?.admin && !known.code && !trustedDevices(resto, 'pos').some((d) => d.id === tillId() && d.pub === pubString(key.pub))) {
      return { status: 'refused', message: 'Caisse à autoriser' };
    }
    const nonce = randomId();
    const msg = await sign(key, { v: KIOSK_LINK_VERSION, t: 'cmd', resto, kiosk: id, till: tillId(), session: l.state.session, nonce, cmd });
    return new Promise<KioskAck>((resolve) => {
      const timer = setTimeout(() => { acks.current.delete(nonce); resolve({ status: 'failed', message: 'Pas de réponse' }); }, cmd === 'diagnose' ? 45000 : 25000);
      acks.current.set(nonce, { kiosk: id, done: (a) => { clearTimeout(timer); resolve(a); } });
      post('cmd', { till: tillId(), kiosk: id, msg });
    });
  }, [resto, post]);

  /** null = associée ; sinon la raison */
  const pair = useCallback(async (id: string, code: string): Promise<string | null> => {
    const key = keyRef.current;
    const l = liveRef.current[id];
    const challenge = l?.state.pairing;
    if (!resto || !key || !channelRef.current) return 'Pas de connexion';
    if (!challenge) return 'Ouvrez le code sur la borne';
    const till = tillId();
    const pub = pubString(key.pub);
    const name = tillName();
    const proof = await pairProof(code, challenge, ['till', resto, id, till, name, pub]);
    const res: any = await new Promise((resolve) => {
      const timer = setTimeout(() => { pairWait.current = null; resolve(null); }, 12000);
      pairWait.current = { kiosk: id, done: (p) => { clearTimeout(timer); pairWait.current = null; resolve(p); } };
      post('pair', { kiosk: id, challenge, till, name, pub, proof });
    });
    if (!res) return 'La borne ne répond pas';
    if (!res.ok) return 'Code incorrect';
    const expected = await pairProof(code, challenge, ['kiosk', resto, id, till, res.pub]);
    if (!sameText(expected, res.proof)) return 'Réponse non reconnue';
    savePaired([...pairedKiosks(resto).filter((k) => k.id !== id), { id, name: l.state.name, pub: res.pub, resto, seen: Date.now(), code: true }]);
    ask();
    return null;
  }, [resto, post, savePaired, ask]);

  const forget = useCallback((id: string) => {
    savePaired(pairedKiosks(resto).filter((k) => k.id !== id || k.admin));
    setLive((l) => { const { [id]: _gone, ...rest } = l; return rest; });
  }, [resto, savePaired]);

  // L'admin a-t-il autorisé CETTE caisse (même identifiant, même clé) ?
  const myPub = keyRef.current ? pubString(keyRef.current.pub) : null;
  const tillAllowed = trustedDevices(resto, 'pos').some((d) => d.id === tillId() && (!myPub || d.pub === myPub));

  const fresh = (at?: number) => !!at && now - at < OFFLINE_MS;
  const kiosks: KioskView[] = [
    ...paired.map((k) => {
      const l = live[k.id];
      const online = !!l?.trusted && fresh(l.at);
      return { id: k.id, name: l?.state.name || k.name, paired: true, allowed: tillAllowed || !k.admin || !!k.code, admin: !!k.admin, online, seen: l?.at || k.seen, state: online ? l.state : null };
    }),
    ...Object.values(live)
      .filter((l) => fresh(l.at) && !paired.some((k) => k.id === l.state.id))
      .map((l) => ({ id: l.state.id, name: l.state.name, paired: false, allowed: false, admin: false, online: true, seen: l.at, state: l.state })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  return { kiosks, tillAllowed, connected, send, waitRestart, pair, forget, supported: linkSupported(), refresh: ask };
};
