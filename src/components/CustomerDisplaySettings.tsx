// Réglages de l'écran client (second écran) : activation et fond.
import { useEffect, useState } from 'react';
import { StudioCard, StudioRow, StudioButton, StudioNote, StudioSectionTitle } from '@/components/ui/studio';
import { toast } from 'sonner';
import CustomerDisplayAds from '@/components/CustomerDisplayAds';
import {
  BRAND_BACKGROUNDS,
  brandBackground,
  getCustomerDisplayAPI,
  readCustomerDisplaySettings,
  type CustomerBgMode,
  type CustomerDisplayBrand,
} from '@/lib/customerDisplay';

const setSetting = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* sans effet */ }
  (window as any).electronAPI?.setSetting?.(key, value);
};

const readBrand = (): CustomerDisplayBrand | null => {
  try {
    const raw = localStorage.getItem('customer_display_brand');
    const brand = raw ? JSON.parse(raw) : null;
    const api = (window as any).electronAPI;
    const restoId = String((api?.getSetting ? api.getSetting('pos_restaurant_id', '') : localStorage.getItem('pos_restaurant_id')) || '');
    return brand && (!brand.id || brand.id === restoId) ? brand : null;
  } catch {
    return null;
  }
};

const Check = () => (
  <svg width="12" height="10" viewBox="0 0 12 10" fill="none" aria-hidden="true"><path d="M1 5l3.5 3.5L11 1.5" stroke="#0B0B0D" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

const Tile = ({ selected, onClick, style, children, label }: any) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    aria-pressed={selected}
    className="relative aspect-[16/10] rounded-[18px] overflow-hidden transition-transform duration-150 active:scale-[0.98] cursor-pointer flex items-center justify-center"
    style={{ ...style, boxShadow: selected ? 'inset 0 0 0 2px var(--st-accent)' : 'inset 0 0 0 1px var(--st-line)' }}
  >
    {children}
    {selected && (
      <span className="absolute top-2 right-2 w-6 h-6 rounded-full flex items-center justify-center" style={{ background: 'var(--st-accent)' }}>
        <Check />
      </span>
    )}
  </button>
);

const CustomerDisplaySettings = () => {
  const api = getCustomerDisplayAPI();
  const [cfg, setCfg] = useState(readCustomerDisplaySettings);
  const [image, setImage] = useState<string | null>(null);
  const [status, setStatus] = useState<{ displays: number; open: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const brand = readBrand();

  const refresh = () => setCfg(readCustomerDisplaySettings());

  useEffect(() => {
    if (!api) return;
    let alive = true;
    const poll = () => api.getStatus().then(s => { if (alive) setStatus(s); }).catch(() => {});
    poll();
    const t = setInterval(poll, 2000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    api.getBackground().then(src => { if (alive) setImage(src); }).catch(() => {});
    return () => { alive = false; };
  }, [cfg.version]);

  if (!api) {
    // Ancienne version de l'appli (ou navigateur) : les pubs se gèrent quand même, elles sont dans Supabase
    return (
      <div className="flex flex-col gap-6">
        <StudioCard>
          <StudioRow label="Écran client" value="Version trop ancienne" tone="idle" />
        </StudioCard>
        <CustomerDisplayAds />
      </div>
    );
  }

  const setMode = (mode: CustomerBgMode, extra?: [string, string]) => {
    if (extra) setSetting(extra[0], extra[1]);
    setSetting('customer_display_bg_mode', mode);
    refresh();
  };

  const pickImage = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api.pickBackground();
      if (res.success) toast.success('Image enregistrée');
      else if (!res.canceled) toast.error('Image illisible');
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const removeImage = async () => {
    await api.clearBackground();
    setImage(null);
    refresh();
  };

  const current = brandBackground(cfg.mode, cfg.gradient, brand);
  const previewBg = cfg.mode === 'image' && image ? `center / cover no-repeat url("${image}")` : current.css;
  const previewLight = !(cfg.mode === 'image' && image) && current.light;
  const secondary = brand?.secondary || '#1f2937';

  const secondScreen = (status?.displays || 0) > 1;

  return (
    <div className="flex flex-col gap-8">
      {/* Activation */}
      <StudioCard>
        <StudioRow
          label="Écran client"
          trailing={status ? (
            <span className="text-[16px] whitespace-nowrap" style={{ color: 'var(--st-text-2)' }}>
              {secondScreen ? (status.open ? 'Affiché' : 'Détecté') : 'Aucun 2e écran'}
            </span>
          ) : undefined}
          toggle={{ checked: cfg.enabled, onChange: () => { setSetting('customer_display_enabled', String(!cfg.enabled)); refresh(); } }}
        />
      </StudioCard>

      {/* Fond */}
      <div className={`flex flex-col gap-4 transition-opacity duration-150 ${cfg.enabled ? '' : 'opacity-40 pointer-events-none'}`}>
        <StudioSectionTitle>Fond</StudioSectionTitle>
        {/* Aperçu (couleurs du restaurant : c'est l'écran vu par le client) */}
        <div className="relative w-full aspect-video rounded-[22px] overflow-hidden" style={{ background: previewBg }}>
          {cfg.mode === 'image' && image && (
            <div className="absolute inset-0" style={{ background: `linear-gradient(180deg, ${secondary}59 0%, ${secondary}33 45%, ${secondary}d9 100%)` }} />
          )}
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4">
            {brand?.logo && (
              <div className="w-28 h-28 rounded-[28%] bg-white/10 border border-white/10 backdrop-blur-xl flex items-center justify-center shadow-2xl">
                <img src={brand.logo} alt="" className="w-[78%] h-[78%] object-contain" />
              </div>
            )}
            {brand?.name && (
              <div className={`text-3xl font-black uppercase tracking-[0.08em] ${previewLight ? 'text-slate-900' : 'text-white'}`}>{brand.name}</div>
            )}
          </div>
        </div>

        {/* Fonds aux couleurs du restaurant */}
        <div className="grid grid-cols-5 gap-3">
          {BRAND_BACKGROUNDS.map(b => {
            const selected = cfg.mode !== 'image' && current.id === b.id;
            return (
              <Tile
                key={b.id}
                label={`Fond ${b.id}`}
                selected={selected}
                onClick={() => setMode('gradient', ['customer_display_bg_gradient', b.id])}
                style={{ background: brandBackground('gradient', b.id, brand).css }}
              >
                {brand?.logo && <img src={brand.logo} alt="" className="w-10 h-10 object-contain drop-shadow" />}
              </Tile>
            );
          })}
        </div>

        {/* Image (fichier local : Windows seulement) */}
        {api.supportsImage !== false && (
          <div className="flex items-center gap-3">
            {image ? (
              <>
                <div className="flex-1">
                  <Tile label="Image de fond" selected={cfg.mode === 'image'} onClick={() => setMode('image')} style={{ background: `center / cover no-repeat url("${image}")`, aspectRatio: 'auto', height: 96, width: '100%' }} />
                </div>
                <StudioButton onClick={pickImage} disabled={busy}>Changer</StudioButton>
                <StudioButton variant="danger" onClick={removeImage}>Retirer</StudioButton>
              </>
            ) : (
              <StudioButton onClick={pickImage} disabled={busy}>{busy ? '…' : 'Ajouter une image'}</StudioButton>
            )}
          </div>
        )}
        {!secondScreen && status && <StudioNote>Branchez un 2e écran pour l'afficher.</StudioNote>}
      </div>

      <CustomerDisplayAds />
    </div>
  );
};

export default CustomerDisplaySettings;
