// Réglages > Écran client : pubs.
// Table existante restaurant_images (partagée avec la borne et l'app) :
//   Caisse1..5 gérées ici ; Borne1..3 (borne) et Pub1..2 (app) affichées aussi, en lecture seule.
// Les écrans clients téléchargent les fichiers et les gardent en cache (voir electron/main.js).
import { useEffect, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { StudioCard, StudioRow, StudioSectionTitle, StudioNote } from '@/components/ui/studio';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabaseClient';
import {
  AD_NAMES,
  ADS_BUCKET,
  ADS_TABLE,
  CAISSE_AD_SLOTS,
  adSource,
  getCustomerDisplayAPI,
  mediaTypeFromUrl,
  readAdImageDuration,
  readHiddenAdIds,
  rowsToAds,
  setAdHidden,
  type RestaurantImageRow,
} from '@/lib/customerDisplay';

const MAX_SIZE = 100 * 1024 * 1024;
const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,video/webm';

const getRestaurantId = (): string | null => {
  try {
    const api = (window as any).electronAPI;
    const v = api?.getSetting ? api.getSetting('pos_restaurant_id', null) : localStorage.getItem('pos_restaurant_id');
    const id = v === null || v === undefined ? '' : String(v).trim();
    return id && id !== 'null' && id !== 'undefined' ? id : null;
  } catch {
    return null;
  }
};

const notifyScreen = () => getCustomerDisplayAPI()?.refresh?.();

const Media = ({ url }: { url: string }) =>
  mediaTypeFromUrl(url) === 'video' ? (
    <>
      <video src={url} muted preload="metadata" className="w-full h-full object-contain" />
      <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <span className="w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center"><Play size={20} fill="white" /></span>
      </span>
    </>
  ) : (
    <img src={url} alt="" className="w-full h-full object-contain" loading="lazy" />
  );

const pill = 'h-10 px-4 rounded-full text-[14px] font-semibold active:scale-95 transition-transform disabled:opacity-40';

type AdState = 'onscreen' | 'loading' | 'hidden' | 'unknown';
const STATE_BADGE: Record<AdState, { color: string; label: string }> = {
  onscreen: { color: 'var(--st-accent)', label: 'À l’écran' },
  loading: { color: 'var(--st-warn)', label: 'Téléchargement' },
  hidden: { color: 'var(--st-text-3)', label: 'Masquée' },
  unknown: { color: 'transparent', label: '' },
};
// Point de couleur + mot (style Studio)
const StateBadge = ({ state }: { state: AdState }) => {
  const b = STATE_BADGE[state];
  if (!b.label) return null;
  return (
    <span className="absolute top-2 right-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-medium bg-black/70 text-white">
      <span className="w-2 h-2 rounded-full" style={{ background: b.color }} />
      {b.label}
    </span>
  );
};

const CustomerDisplayAds = () => {
  const [restaurantId] = useState(getRestaurantId);
  const [rows, setRows] = useState<RestaurantImageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [duration, setDuration] = useState(readAdImageDuration);
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingSlot = useRef<string | null>(null);

  // État de l'écran client : 2e écran branché, fenêtre ouverte, pubs déjà prêtes en local
  const api = getCustomerDisplayAPI();
  const [screen, setScreen] = useState<{ displays: number; open: boolean } | null>(null);
  const [onScreenIds, setOnScreenIds] = useState<Set<string>>(new Set());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(readHiddenAdIds);

  // Pub borne / app : masquée ou réaffichée sur l'écran client de cette caisse uniquement
  const toggleShared = (id: string | number) => {
    const next = setAdHidden(id, !hiddenIds.has(String(id)));
    setHiddenIds(new Set(next));
    notifyScreen();
  };
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const readScreen = async () => {
    if (!api) return;
    try {
      const [st, cached] = await Promise.all([api.getStatus?.(), api.getCachedAds?.()]);
      if (st) setScreen(st);
      setOnScreenIds(new Set((cached || []).map(a => String(a.id))));
      setCheckedAt(new Date());
    } catch {
      /* exe ancien ou écran indisponible */
    }
  };

  useEffect(() => {
    readScreen();
    const t = setInterval(readScreen, 3000);
    return () => clearInterval(t);
  }, []);

  const refreshScreen = async () => {
    setRefreshing(true);
    notifyScreen();
    await load();
    // Laisse le temps à l'écran client de relire la liste et de télécharger
    setTimeout(async () => { await readScreen(); setRefreshing(false); }, 2500);
  };

  const load = async () => {
    if (!restaurantId) return;
    const { data, error } = await supabase
      .from(ADS_TABLE)
      .select('id, nom, image_url, restaurant_id, is_active')
      .eq('restaurant_id', restaurantId)
      .in('nom', AD_NAMES);
    setLoading(false);
    if (error) { toast.error('Pubs : chargement impossible'); return; }
    setRows((data as RestaurantImageRow[]) || []);
  };

  useEffect(() => {
    if (!restaurantId) { setLoading(false); return; }
    load();
  }, [restaurantId]);

  const bySlot = (slot: string) => rows.find(r => r.nom === slot && r.image_url);

  const pick = (slot: string) => {
    pendingSlot.current = slot;
    inputRef.current?.click();
  };

  // Même fonctionnement que les pubs de la borne : fichier « pub-<emplacement>-<date> » dans Images, ligne mise à jour ou créée
  const upload = async (file: File | undefined) => {
    const slot = pendingSlot.current;
    if (inputRef.current) inputRef.current.value = '';
    if (!file || !slot || !restaurantId) return;
    if (!ACCEPT.split(',').includes(file.type)) { toast.error('Format non pris en charge'); return; }
    if (file.size > MAX_SIZE) { toast.error('Fichier de plus de 100 Mo'); return; }

    setBusySlot(slot);
    try {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      const fileName = `pub-${slot.toLowerCase()}-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from(ADS_BUCKET).upload(fileName, file, { cacheControl: '3600', upsert: true, contentType: file.type });
      if (upErr) throw upErr;
      const { data: { publicUrl } } = supabase.storage.from(ADS_BUCKET).getPublicUrl(fileName);

      const existing = rows.find(r => r.nom === slot);
      const { error } = existing
        ? await supabase.from(ADS_TABLE).update({ image_url: publicUrl, is_active: true }).eq('id', existing.id)
        : await supabase.from(ADS_TABLE).insert([{ nom: slot, image_url: publicUrl, restaurant_id: restaurantId, is_active: true }]);
      if (error) throw error;
      await load();
      notifyScreen();
    } catch (err: any) {
      toast.error(`Envoi impossible : ${err?.message || 'erreur'}`);
    } finally {
      setBusySlot(null);
    }
  };

  const toggle = async (row: RestaurantImageRow) => {
    const next = row.is_active === false;
    setRows(rs => rs.map(r => (r.id === row.id ? { ...r, is_active: next } : r)));
    const { error } = await supabase.from(ADS_TABLE).update({ is_active: next }).eq('id', row.id);
    if (error) { toast.error('Modification impossible'); load(); return; }
    notifyScreen();
  };

  const remove = async (row: RestaurantImageRow) => {
    setBusySlot(row.nom);
    const { error } = await supabase.from(ADS_TABLE).delete().eq('id', row.id);
    setBusySlot(null);
    if (error) { toast.error('Suppression impossible'); return; }
    setRows(rs => rs.filter(r => r.id !== row.id));
    notifyScreen();
  };

  const changeDuration = (delta: number) => {
    const v = Math.min(60, Math.max(3, duration + delta));
    setDuration(v);
    try { localStorage.setItem('customer_display_ad_duration', String(v)); } catch { /* sans effet */ }
    (window as any).electronAPI?.setSetting?.('customer_display_ad_duration', String(v));
  };

  if (!restaurantId) return null;

  const adState = (row: RestaurantImageRow | undefined): AdState => {
    if (!row || !api) return 'unknown';
    if (row.is_active === false || hiddenIds.has(String(row.id))) return 'hidden';
    return onScreenIds.has(String(row.id)) ? 'onscreen' : 'loading';
  };
  const activeRows = rowsToAds(rows).filter(r => !hiddenIds.has(String(r.id)));
  const onScreenCount = activeRows.filter(r => onScreenIds.has(String(r.id))).length;
  const loadingCount = activeRows.length - onScreenCount;

  // Pubs borne et app, affichées aussi sur l'écran client (gérées ailleurs)
  const shared = rowsToAds(rows.map(r => ({ ...r, is_active: true }))).filter(r => adSource(r.nom) !== 'caisse');

  const screenLabel = !api ? 'Caisse Windows seulement'
    : screen?.open ? 'Allumé' : screen && screen.displays < 2 ? 'Pas de 2e écran' : 'Fermé';
  const screenTone = !api ? 'idle' : screen?.open ? 'ok' : screen && screen.displays < 2 ? 'idle' : 'warn';

  return (
    <div className="flex flex-col gap-4">
      <StudioSectionTitle>Pubs</StudioSectionTitle>

      <StudioCard>
        <StudioRow label="Affichage" value={screenLabel} tone={screenTone as any} />
        {api && <StudioRow label="À l’écran" value={`${onScreenCount}${loadingCount > 0 ? ` · ${loadingCount} en téléchargement` : ''}`} tone={loadingCount > 0 ? 'warn' : 'ok'} />}
        <StudioRow
          label="Durée d’une image"
          trailing={
            <span className="flex items-center gap-2" aria-label="Durée d'une image">
              <button type="button" aria-label="Moins longtemps" onClick={() => changeDuration(-1)} className="w-11 h-11 rounded-full text-[22px] active:scale-95" style={{ background: 'var(--st-raised)' }}>−</button>
              <span className="w-12 text-center text-[16px] tabular-nums" style={{ color: 'var(--st-text-2)' }}>{duration} s</span>
              <button type="button" aria-label="Plus longtemps" onClick={() => changeDuration(1)} className="w-11 h-11 rounded-full text-[22px] active:scale-95" style={{ background: 'var(--st-raised)' }}>+</button>
            </span>
          }
        />
        {api && (
          <StudioRow
            label="Actualiser l’écran"
            value={refreshing ? '…' : checkedAt ? `Vérifié à ${checkedAt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : ''}
            onClick={refreshing ? undefined : refreshScreen}
          />
        )}
      </StudioCard>

      {loading ? (
        <StudioNote>Chargement…</StudioNote>
      ) : (
        <>
          {/* Emplacements de la caisse */}
          <div className="grid grid-cols-3 gap-3">
            {CAISSE_AD_SLOTS.map((slot, i) => {
              const row = bySlot(slot);
              const busy = busySlot === slot;
              if (!row) {
                return (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => pick(slot)}
                    disabled={!!busySlot}
                    aria-label={`Ajouter une pub (${slot})`}
                    className="relative aspect-video rounded-[18px] flex items-center justify-center text-[15px] font-semibold active:scale-[0.98] transition-transform disabled:cursor-wait"
                    style={{ background: 'var(--st-card)', color: 'var(--st-text-2)', boxShadow: 'inset 0 0 0 1px var(--st-line)' }}
                  >
                    <span className="absolute top-2 left-3 text-[13px] font-medium" style={{ color: 'var(--st-text-3)' }}>{i + 1}</span>
                    {busy ? 'Envoi…' : 'Ajouter'}
                  </button>
                );
              }
              const off = row.is_active === false;
              return (
                <div key={slot} className="rounded-[18px] overflow-hidden" style={{ background: 'var(--st-card)' }}>
                  <div className={`relative aspect-video bg-black ${off ? 'opacity-40' : ''}`}>
                    <Media url={row.image_url!} />
                    <span className="absolute top-2 left-2 w-7 h-7 rounded-full bg-black/70 text-white text-[13px] font-semibold flex items-center justify-center">{i + 1}</span>
                    <StateBadge state={adState(row)} />
                    {busy && <span className="absolute inset-0 bg-black/50 flex items-center justify-center text-white text-[14px]">Envoi…</span>}
                  </div>
                  <div className="p-2 flex items-center justify-between gap-1">
                    <button type="button" onClick={() => pick(slot)} disabled={!!busySlot} className={pill} style={{ background: 'var(--st-raised)', color: 'var(--st-text)' }}>Changer</button>
                    <div className="flex gap-1">
                      <button type="button" onClick={() => toggle(row)} disabled={!!busySlot} className={pill} style={{ color: 'var(--st-text-2)' }}>{off ? 'Afficher' : 'Masquer'}</button>
                      <button type="button" onClick={() => remove(row)} disabled={!!busySlot} className={pill} style={{ color: 'var(--st-danger)' }}>Retirer</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pubs borne et app (lecture seule) */}
          {shared.length > 0 && (
            <div>
              <StudioSectionTitle>Pubs borne et appli</StudioSectionTitle>
              <div className="grid grid-cols-5 gap-3">
                {shared.map(row => {
                  const masked = hiddenIds.has(String(row.id));
                  const off = rows.find(r => r.id === row.id)?.is_active === false || masked;
                  return (
                    <div key={row.id} className={`relative aspect-video rounded-[14px] overflow-hidden bg-black ${off ? 'opacity-40' : ''}`}>
                      <Media url={row.image_url!} />
                      <StateBadge state={adState(rows.find(r => r.id === row.id))} />
                      {/* Masquer sur l'écran client (la pub reste sur la borne / l'app) */}
                      <button
                        type="button"
                        onClick={() => toggleShared(row.id)}
                        aria-label={masked ? 'Afficher sur l’écran client' : 'Masquer sur l’écran client'}
                        className="absolute bottom-1.5 right-1.5 h-8 px-3 rounded-full bg-black/70 text-white text-[12px] font-semibold active:scale-95"
                      >
                        {masked ? 'Afficher' : 'Masquer'}
                      </button>
                      <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-full bg-black/70 text-white text-[11px] font-medium">
                        {adSource(row.nom) === 'borne' ? 'Borne' : 'Appli'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <input ref={inputRef} type="file" accept={ACCEPT} className="hidden" onChange={e => upload(e.target.files?.[0])} />
    </div>
  );
};

export default CustomerDisplayAds;
