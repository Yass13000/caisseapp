// Réglages des TPE SumUp Solo : serveur, appairage, choix du TPE de cette caisse.
import { useCallback, useEffect, useState } from 'react';
import { StudioButton, StudioChoice, StudioInput, StudioNote, StudioStatus } from '@/components/ui/studio';
import { toast } from 'sonner';
import TerminalReseauReglage from '@/components/TerminalReseauReglage';
import { choisirTerminalReseau, terminalReseau, type TerminalReseau } from '@/lib/terminal/caisseAp';
import {
  type SoloReader,
  getSelectedReader,
  getSoloApiUrl,
  getSoloPosKey,
  listReaders,
  pairReader,
  saveSoloServer,
  selectReader,
  unpairReader,
} from '@/services/sumupSolo';

const SumUpSoloSettings = () => {
  const [url, setUrl] = useState(getSoloApiUrl());
  const [posKey, setPosKey] = useState(getSoloPosKey());
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [readers, setReaders] = useState<SoloReader[]>([]);
  const [affiliateReady, setAffiliateReady] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState(getSelectedReader()?.id || '');
  const [reseau, setReseau] = useState(terminalReseau()); // TPE de la banque : un seul terminal à la fois
  const [showPair, setShowPair] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [pairing, setPairing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await listReaders();
      setReaders(data.readers);
      setAffiliateReady(data.affiliate_ready);
      // Le TPE choisi a été retiré du compte : la caisse repasse en encaissement manuel
      const current = getSelectedReader();
      if (current && !data.readers.some((r) => r.id === current.id)) {
        selectReader(null);
        setSelectedId('');
      }
    } catch (err: any) {
      setError(err?.message || 'Lecture des TPE impossible.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const saveServer = () => {
    saveSoloServer(url, posKey);
    setUrl(getSoloApiUrl());
    toast.success('Serveur enregistré');
    refresh();
  };

  const choose = (reader: SoloReader | null) => {
    selectReader(reader ? { id: reader.id, name: reader.name } : null);
    setSelectedId(reader?.id || '');
    choisirTerminalReseau(null);
    setReseau(null);
    toast.success(reader ? `Paiements carte sur « ${reader.name} »` : 'Paiement carte manuel');
  };

  const choisirReseau = (t: TerminalReseau | null) => {
    choisirTerminalReseau(t);
    setReseau(t);
    if (t) { selectReader(null); setSelectedId(''); toast.success('TPE relié'); }
  };

  const pair = async () => {
    if (pairing) return;
    setPairing(true);
    try {
      const { reader } = await pairReader(code, name);
      toast.success(`TPE « ${reader.name} » appairé`);
      setCode('');
      setName('');
      setShowPair(false);
      await refresh();
      // Premier TPE de la caisse : choisi d'office
      if (!getSelectedReader() && !terminalReseau()) choose({ ...reader, online: true } as SoloReader);
    } catch (err: any) {
      toast.error(err?.message || 'Appairage impossible.');
    } finally {
      setPairing(false);
    }
  };

  const remove = async (reader: SoloReader) => {
    try {
      await unpairReader(reader.id);
      if (selectedId === reader.id) choose(null);
      setConfirmDelete('');
      toast.success(`TPE « ${reader.name} » retiré`);
      refresh();
    } catch (err: any) {
      toast.error(err?.message || 'Suppression impossible.');
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {error && <StudioNote tone="danger">{error}</StudioNote>}
      {!error && !affiliateReady && <StudioNote tone="warn">Clé SumUp absente pour ce restaurant : les paiements seront refusés.</StudioNote>}

      <div className="flex flex-col gap-3">
        {/* Encaissement manuel : la caisse enregistre « Carte » sans piloter de TPE */}
        <StudioChoice label="Manuel" detail="Sans TPE piloté" selected={!selectedId && !reseau} onClick={() => choose(null)} />
        <TerminalReseauReglage actif={reseau} onChoisir={choisirReseau} />
        {readers.map((r) => {
          const usable = r.pairing === 'paired';
          const selected = selectedId === r.id;
          return (
            <div key={r.id} className="flex items-center gap-3">
              <div className={`flex-1 min-w-0 ${usable ? '' : 'opacity-50 pointer-events-none'}`}>
                <StudioChoice
                  label={r.name}
                  detail={
                    usable
                      ? <StudioStatus tone={r.online ? 'ok' : 'danger'}>{r.online ? 'En ligne' : 'Hors ligne'}{r.battery != null ? ` · ${r.battery} %` : ''}</StudioStatus>
                      : r.pairing === 'processing' ? 'Appairage en attente' : 'Appairage expiré'
                  }
                  selected={selected}
                  onClick={() => choose(r)}
                />
              </div>
              {confirmDelete === r.id ? (
                <StudioButton variant="danger" onClick={() => remove(r)}>Retirer</StudioButton>
              ) : (
                <button
                  type="button"
                  aria-label={`Retirer ${r.name}`}
                  onClick={() => setConfirmDelete(r.id)}
                  className="h-14 px-4 rounded-full text-[15px] font-semibold active:scale-95 transition-transform"
                  style={{ color: 'var(--st-text-3)' }}
                >
                  Retirer
                </button>
              )}
            </div>
          );
        })}
      </div>

      {showPair ? (
        <div className="flex flex-col gap-3 rounded-[22px] p-5" style={{ background: 'var(--st-raised)' }}>
          <StudioNote>Sur le Solo : Connexions → API → Connecter, puis saisissez le code affiché.</StudioNote>
          <StudioInput
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9))}
            placeholder="CODE"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            className="text-center tracking-[0.3em] uppercase"
            style={{ background: 'var(--st-card)' }}
          />
          <StudioInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Nom (ex. Comptoir)" maxLength={60} style={{ background: 'var(--st-card)' }} />
          <div className="grid grid-cols-2 gap-3">
            <StudioButton onClick={() => setShowPair(false)}>Annuler</StudioButton>
            <StudioButton variant="primary" disabled={pairing || code.length < 8 || !name.trim()} onClick={pair}>
              {pairing ? '…' : 'Appairer'}
            </StudioButton>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <StudioButton variant="primary" onClick={() => setShowPair(true)}>Ajouter un TPE</StudioButton>
          <StudioButton onClick={() => !loading && refresh()}>{loading ? '…' : 'Actualiser'}</StudioButton>
        </div>
      )}

      {/* Avancé : serveur (inutile dans une installation normale) */}
      <details open={showAdvanced} onToggle={(e) => setShowAdvanced((e.target as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-[15px] font-medium" style={{ color: 'var(--st-text-3)' }}>Avancé</summary>
        <div className="mt-3 flex flex-col gap-3">
          <StudioInput value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Adresse du serveur (https://…)" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url" className="text-[16px]" />
          <StudioInput value={posKey} onChange={(e) => setPosKey(e.target.value)} placeholder="Clé d'appareil (facultative)" type="password" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="text-[16px]" />
          <StudioButton onClick={saveServer}>Enregistrer le serveur</StudioButton>
        </div>
      </details>
    </div>
  );
};

export default SumUpSoloSettings;
