// Terminal de la banque relié par le réseau du magasin (Q25, Ingenico, Verifone…) : adresse, vérification, choix.
// Invisible tant que l'application installée ne sait pas joindre un terminal.
import { useState } from 'react';
import { StudioButton, StudioChoice, StudioInput, StudioNote } from '@/components/ui/studio';
import { PORT_HABITUEL, adresseLocale, verifierLiaison, type TerminalReseau } from '@/lib/terminal/caisseAp';
import { tuyau } from '@/lib/terminal/tuyau';

interface Props {
  actif: TerminalReseau | null;
  onChoisir: (t: TerminalReseau | null) => void;
}

const TerminalReseauReglage = ({ actif, onChoisir }: Props) => {
  const [ouvert, setOuvert] = useState(false);
  const [hote, setHote] = useState(actif?.hote || '');
  const [port, setPort] = useState(String(actif?.port || PORT_HABITUEL));
  const [enCours, setEnCours] = useState(false);
  const [etat, setEtat] = useState<{ ok: boolean; message: string } | null>(null);
  if (!tuyau() && !actif) return null;

  const relier = async () => {
    if (enCours) return;
    const h = hote.trim(), p = Number(port);
    if (!adresseLocale(h) || !(p > 0 && p < 65536)) { setEtat({ ok: false, message: 'Adresse invalide' }); return; }
    setEnCours(true);
    const r = await verifierLiaison(h, p);
    setEnCours(false);
    setEtat(r);
    if (r.ok) { onChoisir({ hote: h, port: p, nom: 'TPE' }); setOuvert(false); }
  };

  return (
    <div className="flex flex-col gap-3">
      <StudioChoice
        label="TPE de la banque"
        detail={actif ? actif.hote : 'Par le réseau'}
        selected={Boolean(actif)}
        onClick={() => { setEtat(null); setOuvert((o) => !o); }}
      />
      {ouvert && (
        <div className="flex flex-col gap-3 rounded-[22px] p-5" style={{ background: 'var(--st-raised)' }}>
          <StudioNote>Sur le TPE : connexion caisse, Concert version 3, IP.</StudioNote>
          <StudioInput value={hote} onChange={(e) => setHote(e.target.value.replace(/[^\d.]/g, ''))} placeholder="Adresse (192.168.1.50)" inputMode="decimal" autoComplete="off" style={{ background: 'var(--st-card)' }} />
          <StudioInput value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="Port" inputMode="numeric" autoComplete="off" style={{ background: 'var(--st-card)' }} />
          {etat && !etat.ok && <StudioNote tone="danger">{etat.message}</StudioNote>}
          <div className="grid grid-cols-2 gap-3">
            <StudioButton onClick={() => setOuvert(false)}>Annuler</StudioButton>
            <StudioButton variant="primary" onClick={relier}>{enCours ? '…' : 'Relier'}</StudioButton>
          </div>
        </div>
      )}
    </div>
  );
};

export default TerminalReseauReglage;
