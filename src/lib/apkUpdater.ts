// Mise à jour de l'APK Android depuis les réglages (module natif ApkUpdater, le même que la Borne et DRIVE).
// Publication : `npm run release:apk` (voir scripts/release-apk.mjs). Fichier identique dans la Caisse,
// le KDS et l'écran d'appel, sauf APP ci-dessous.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

const APP = 'caisse';
const BASE = (import.meta.env.VITE_APK_RELEASES_URL as string | undefined)
  || `${String(import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '')}/storage/v1/object/public/apk-releases`;
export const APK_MANIFEST_URL = `${BASE.replace(/\/+$/, '')}/${APP}/latest.json`;
const EVERY_MS = 3 * 60 * 60 * 1000;

interface Manifest { versionCode: number; versionName: string; sha256: string; size: number; notes?: string; parts: string[] }
interface Info { versionCode: number; versionName: string; canInstall: boolean; lastError: string; readyVersionCode: number }
interface UpdaterPlugin {
  getInfo(): Promise<Info>;
  check(o: { url: string }): Promise<{ available: boolean; versionCode: number; versionName: string; notes: string; canInstall: boolean; manifest: Manifest }>;
  download(o: { manifest: Manifest }): Promise<{ ready: boolean }>;
  install(o: { versionCode: number }): Promise<{ started: boolean }>;
  openInstallPermission(): Promise<void>;
  addListener(e: 'progress', cb: (p: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
  addListener(e: 'installerClosed', cb: () => void): Promise<PluginListenerHandle>;
}
const Updater = registerPlugin<UpdaterPlugin>('ApkUpdater');

export type ApkStep = 'checking' | 'latest' | 'available' | 'permission' | 'downloading' | 'installing' | 'error';

const errorText = (e: unknown) => {
  const m = String((e as Error)?.message || e || '');
  if (/Empreinte|Taille|illisible|Signature|Mauvaise application|Numéro/i.test(m)) return 'Fichier refusé, réessayez';
  if (/Espace/i.test(m)) return 'Espace insuffisant';
  if (/HTTP|timeout|Unable|connect|reset|host|network|Software caused|unexpected end/i.test(m)) return 'Connexion coupée';
  return m.replace(/^Vérification impossible : /, '') || 'Échec';
};

/**
 * État de la mise à jour de l'appli Android. `blocker()` est relu juste avant d'installer :
 * s'il renvoie un texte (vente en cours…), rien n'est installé.
 */
export const useApkUpdate = (blocker: () => string | null = () => null) => {
  const [supported, setSupported] = useState(false);
  const [step, setStep] = useState<ApkStep>('checking');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState<Manifest | null>(null);
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState('');
  const stepRef = useRef(step);
  stepRef.current = step;
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;

  const check = useCallback(async () => {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
    let info: Info;
    try { info = await Updater.getInfo(); } catch { return; } // ancien APK sans le module : ligne cachée
    setSupported(true);
    setCurrent(info.versionName);
    if (['downloading', 'installing'].includes(stepRef.current)) return;
    setStep('checking');
    setError('');
    try {
      const r = await Updater.check({ url: APK_MANIFEST_URL });
      setNext(r.available ? r.manifest : null);
      setStep(r.available ? 'available' : 'latest');
    } catch (e) {
      // Rien de publié pour cette appli : la version installée est la dernière
      setNext(null);
      if (/HTTP 4/.test(String((e as Error)?.message))) setStep('latest');
      else { setStep('error'); setError('Pas de connexion'); }
    }
  }, []);

  useEffect(() => {
    void check();
    const timer = setInterval(() => void check(), EVERY_MS);
    return () => clearInterval(timer);
  }, [check]);

  const install = useCallback(async () => {
    if (!next) return;
    setError('');
    const busy = blockerRef.current();
    if (busy) { setError(busy); setStep('available'); return; }
    try {
      if (!(await Updater.getInfo()).canInstall) {
        setStep('permission');
        await Updater.openInstallPermission();
        return;
      }
      setPercent(0);
      setStep('downloading');
      const sub = await Updater.addListener('progress', (p) => setPercent(p.total > 0 ? Math.min(100, Math.round((p.received / p.total) * 100)) : 0));
      try { await Updater.download({ manifest: next }); } finally { void sub.remove(); }
      const late = blockerRef.current();
      if (late) { setError(late); setStep('available'); return; }
      setStep('installing');
      await Updater.install({ versionCode: next.versionCode });
    } catch (e) {
      setError(errorText(e));
      setStep('error');
    }
  }, [next]);

  // Retour dans l'appli : autorisation donnée, ou installation annulée dans l'installateur d'Android
  // (réussie, l'appli est remplacée et ne revient pas ici)
  useEffect(() => {
    if (!supported) return;
    const permission = () => {
      if (stepRef.current !== 'permission') return;
      Updater.getInfo().then((info) => { if (info.canInstall && stepRef.current === 'permission') setStep('available'); }).catch(() => {});
    };
    const closed = Updater.addListener('installerClosed', () => {
      if (stepRef.current === 'installing') setStep('available');
    });
    const timer = setInterval(permission, 1500);
    return () => { void closed.then((h) => h.remove()); clearInterval(timer); };
  }, [supported]);

  const busy = step === 'checking' || step === 'downloading';
  /** Texte court pour la ligne des réglages */
  const label = next ? `Version ${next.versionName}` : step === 'checking' ? 'Vérification' : step === 'error' ? 'À vérifier' : 'À jour';
  const action = step === 'downloading' ? `Téléchargement ${percent} %`
    : step === 'installing' ? 'Installation'
    : step === 'checking' ? 'Vérification'
    : step === 'permission' ? 'Autoriser'
    : next ? 'Installer' : 'Vérifier';
  return { supported, step, current, next, percent, error, busy, label, action, check, install: () => (next ? install() : check()) };
};

export type ApkUpdate = ReturnType<typeof useApkUpdate>;
