// Réglage imprimante ticket simplifié — même système et même interface que la borne.
// Par défaut : AUTOMATIQUE — la caisse trouve seule l'imprimante ticket branchée (USB ou réseau).
// On peut quand même en forcer une ; si elle est débranchée, la caisse reprend l'automatique.
// Une carte par rôle : ticket client, bon cuisine, rapports Z/X, livraison.
import React, { useCallback, useEffect, useState } from 'react';
import { StudioButton, StudioChoice, StudioInput, StudioNote, StudioSheet, StudioStatus, type StudioTone } from '@/components/ui/studio';
import { toast } from 'sonner';
import { ensureAndroidPrinting } from '@/lib/androidPrinting';

type RankedPrinter = {
  name: string;
  isDefault?: boolean;
  port?: string;
  driver?: string;
  score?: number;
  virtual?: boolean;
};

type PrinterAuto = {
  selected: string;
  reason: 'choisie' | 'automatique' | 'remplacement' | 'aucune';
  auto?: string;
  printers: RankedPrinter[];
  lastPrint: { at: string | null; ok: boolean | null; printer: string; error: string; label: string };
  appVersion?: string;
  errors?: string[];
};

type PrintResult = { success: boolean; error?: string };

// Caisse Android (APK ≥ 1.4.0) : module d'impression installé dans window.electronAPI
const api = () => {
  ensureAndroidPrinting();
  const w = (window as any).electronAPI;
  return typeof w?.printerAuto === 'function' ? w : null;
};

export const hasAutoPrinter = () => {
  try {
    return !!api();
  } catch {
    return false;
  }
};

/** Filet de sécurité : si une carte plante, les réglages reviennent à l'ancienne liste au lieu de se bloquer */
export class PrinterCardsBoundary extends React.Component<{ onError: () => void; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err: unknown) {
    console.warn('Réglages imprimantes (cartes) indisponibles, retour à la liste classique :', err);
    this.props.onError();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// Une recherche lancée depuis une carte met à jour les autres
const UPDATED_EVENT = 'caisse-printers-updated';

const portLabel = (port = '') => {
  if (/^usb/i.test(port)) return 'USB';
  if (/^com/i.test(port)) return 'Série';
  if (/^(ip_|tcp|wsd|\d)/i.test(port)) return 'Réseau';
  return port ? port : '';
};

const timeLabel = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
};

interface Props {
  /** Ex. « Imprimante ticket client » */
  title: string;
  /** caisse | cuisine | rapports | livraison */
  role: string;
  savedName: string;
  /** false = réglage refusé (rien n'est enregistré, le message est affiché par l'appelant) */
  onSave: (name: string) => Promise<boolean | void> | boolean | void;
  /** Ce que fait l'automatique pour ce rôle, ex. « même que le ticket client » */
  autoHint?: string;
  /** Ticket de test du rôle (sinon un petit ticket « TEST CAISSE ») */
  onTest?: (target: string) => Promise<PrintResult>;
}

const TicketPrinterCard: React.FC<Props> = ({ title, role, savedName, onSave, autoHint, onTest }) => {
  const [info, setInfo] = useState<PrinterAuto | null>(null);
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState<'' | 'html' | 'raw'>('');
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(savedName);
  const [manual, setManual] = useState('');

  const refresh = useCallback(async (force = false) => {
    const a = api();
    if (!a) return;
    setLoading(true);
    try {
      setInfo(await a.printerAuto(savedName, force, role));
      if (force) window.dispatchEvent(new Event(UPDATED_EVENT));
    } catch (err) {
      console.warn('Détection imprimante impossible :', err);
    } finally {
      setLoading(false);
    }
  }, [savedName, role]);

  useEffect(() => { refresh(false); }, [refresh]);

  useEffect(() => {
    const onUpdated = () => { refresh(false); };
    window.addEventListener(UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(UPDATED_EVENT, onUpdated);
  }, [refresh]);

  const test = async (mode: 'html' | 'raw', target = savedName) => {
    setTesting(mode);
    try {
      const res: PrintResult = mode === 'html' && onTest ? await onTest(target) : await api().printTest(target, mode, role);
      if (res?.success) toast.success('Ticket de test envoyé');
      else toast.error(`Le test n'a pas imprimé : ${res?.error || 'erreur inconnue'}`, { duration: 10000 });
    } catch (err: any) {
      toast.error(`Erreur d'impression : ${err?.message || err}`);
    } finally {
      setTesting('');
      refresh(false);
    }
  };

  const save = async () => {
    const name = (manual.trim() || choice).trim();
    if ((await onSave(name)) === false) return;
    setOpen(false);
    setManual('');
    toast.success(name ? `Imprimante « ${name} » choisie` : 'Imprimante automatique activée');
  };

  const selected = info?.selected || '';
  const selectedInfo = info?.printers.find((p) => p.name === selected);
  const last = info?.lastPrint;

  let statusText = 'Recherche…';
  let statusTone: StudioTone = 'idle';
  let problem = '';
  if (info) {
    if (!selected) {
      statusText = 'Aucune imprimante';
      statusTone = 'danger';
      problem = info.errors?.length ? `Recherche en échec : ${info.errors[0]}` : 'Branchez l’imprimante puis touchez Actualiser.';
    } else if (last?.ok === false && last.printer === selected) {
      statusText = `Échec à ${timeLabel(last.at)}`;
      statusTone = 'danger';
      problem = last.error || 'La dernière impression a échoué.';
    } else if (info.reason === 'remplacement') {
      statusText = 'Remplacée';
      statusTone = 'warn';
      problem = `« ${savedName} » est introuvable, la caisse imprime sur « ${selected} ».`;
    } else {
      statusText = last?.ok && last.printer === selected ? `Prête · ${timeLabel(last.at)}` : 'Prête';
      statusTone = 'ok';
    }
  }

  const realPrinters = (info?.printers || []).filter((p) => !p.virtual);
  const recommended = info?.auto || realPrinters.find((p) => (p.score || 0) > 0)?.name;

  return (
    <>
      <div className="group relative px-5 pt-5 pb-5 flex flex-col gap-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[13px] font-medium" style={{ color: 'var(--st-text-3)' }}>{title} · {savedName ? 'Choisie' : 'Automatique'}</div>
            <div className="mt-1 text-[21px] font-bold tracking-[-0.01em] truncate">{selected || 'Aucune'}</div>
            {selectedInfo?.port && <div className="text-[15px]" style={{ color: 'var(--st-text-2)' }}>{portLabel(selectedInfo.port)}</div>}
          </div>
          <StudioStatus tone={statusTone}>{statusText}</StudioStatus>
        </div>
        {problem && <StudioNote tone={statusTone === 'danger' ? 'danger' : 'warn'}>{problem}</StudioNote>}
        <div className="grid grid-cols-3 gap-3">
          <StudioButton variant="primary" disabled={testing !== '' || !selected} onClick={() => test('html')}>{testing === 'html' ? '…' : 'Test'}</StudioButton>
          <StudioButton onClick={() => { setChoice(savedName); setManual(''); setOpen(true); refresh(true); }}>Changer</StudioButton>
          <StudioButton disabled={loading} onClick={() => refresh(true)}>{loading ? '…' : 'Actualiser'}</StudioButton>
        </div>
        <span className="pointer-events-none absolute left-5 right-0 bottom-0 h-px group-last:hidden" style={{ background: 'var(--st-line)' }} />
      </div>

      <StudioSheet
        open={open}
        wide
        zIndex={100050}
        title={title}
        onClose={() => setOpen(false)}
        footer={
          <>
            <StudioButton onClick={() => setOpen(false)}>Annuler</StudioButton>
            <StudioButton variant="primary" onClick={save}>Enregistrer</StudioButton>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <StudioChoice
            label="Automatique"
            detail={[autoHint ? `${autoHint.charAt(0).toUpperCase()}${autoHint.slice(1)}` : '', recommended ? `Actuellement ${recommended}` : ''].filter(Boolean).join(' · ') || 'La caisse choisit seule'}
            selected={choice === '' && !manual}
            onClick={() => { setChoice(''); setManual(''); }}
          />
          {realPrinters.map((p) => (
            <StudioChoice
              key={p.name}
              label={p.name}
              badge={p.name === recommended ? 'Ticket' : undefined}
              detail={[portLabel(p.port), p.driver, p.isDefault ? 'par défaut' : ''].filter(Boolean).join(' · ') || undefined}
              selected={choice === p.name && !manual}
              onClick={() => { setChoice(p.name); setManual(''); }}
            />
          ))}
          {loading && realPrinters.length === 0 && <StudioNote>Recherche USB et réseau…</StudioNote>}
          {info && !loading && realPrinters.length === 0 && (
            <StudioNote tone="danger">Aucune imprimante. Branchez-la en USB ou sur le même réseau, allumez-la, puis Actualiser.</StudioNote>
          )}
        </div>

        <details>
          <summary className="cursor-pointer text-[15px] font-medium" style={{ color: 'var(--st-text-3)' }}>Avancé</summary>
          <div className="mt-3 flex flex-col gap-3">
            <StudioInput mono value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Nom exact ou adresse IP" className="text-[16px]" />
            <StudioButton
              disabled={testing !== '' || !(manual.trim() || choice || selected)}
              onClick={() => test('raw', manual.trim() || choice || selected)}
            >
              {testing === 'raw' ? '…' : 'Test texte brut'}
            </StudioButton>
            <div className="font-mono text-[12px] break-all flex flex-col gap-1" style={{ color: 'var(--st-text-3)' }}>
              <div>Application caisse {info?.appVersion || '?'}</div>
              {(info?.printers || []).map((p) => (
                <div key={p.name}>{p.name}{p.isDefault ? ' (défaut)' : ''} — {p.port || '?'} — {p.driver || '?'}{p.virtual ? ' — virtuelle' : ''}</div>
              ))}
              {last?.at && <div>Dernière : {last.label} · {timeLabel(last.at)} · {last.ok ? 'OK' : `échec : ${last.error}`}</div>}
              {(info?.errors || []).map((e, i) => <div key={i} style={{ color: 'var(--st-danger)' }}>{e}</div>)}
            </div>
          </div>
        </details>
      </StudioSheet>
    </>
  );
};

export default TicketPrinterCard;
