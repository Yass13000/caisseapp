// Réglages › Bornes (style Studio) : état, diagnostic et ordres à distance.
import React, { useRef, useState } from 'react';
import { toast } from 'sonner';
import { StudioButton, StudioCard, StudioKeypad, StudioNote, StudioRow, StudioSectionTitle, StudioSheet, type StudioTone } from '@/components/ui/studio';
import { tillId, tillName, useKiosks, type KioskView } from '@/lib/kioskRemote';
import DeviceQr from '@/components/DeviceQr';
import { PAIR_CODE_LENGTH, cleanCode, type DiagLine, type KioskCommand } from '@/lib/kioskLink';
import { logAction } from '@/lib/staff';
import { useStand } from '@/lib/stand';

const SHEET_Z = 100050;
const ACTIVITY = { libre: 'Libre', client: 'Client', paiement: 'Paiement', reglages: 'Réglages' } as const;
const LABEL: Record<KioskCommand, string> = {
  pause: 'Borne-out', resume: 'En service', reload: 'Recharger', 'refresh-app': "Réparer l'affichage", restart: 'Redémarrer',
  shutdown: 'Éteindre', 'print-test': 'Ticket de test', 'flush-orders': 'Envoyer les commandes', identify: 'Faire signe', update: 'Mettre à jour', diagnose: 'Diagnostic',
};
const CONFIRM: KioskCommand[] = ['reload', 'refresh-app', 'restart', 'shutdown', 'update'];

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "à l'instant" : m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} j`;
};
const status = (k: KioskView): { text: string; tone: StudioTone } => {
  if (!k.paired) return { text: k.state?.pairing ? 'Code affiché' : 'À associer', tone: 'warn' };
  if (!k.online || !k.state) return { text: k.seen ? `Hors ligne · ${ago(k.seen)}` : 'Hors ligne', tone: 'danger' };
  if (!k.allowed) return { text: 'Caisse à autoriser', tone: 'warn' };
  if (k.state.waiting) return { text: `${LABEL[k.state.waiting] || 'Ordre'} en attente`, tone: 'warn' };
  if (k.state.update === 'running') return { text: 'Mise à jour…', tone: 'warn' };
  if (k.state.paused) return { text: 'Borne-out', tone: 'warn' };
  if (k.state.update === 'available') return { text: 'Mise à jour prête', tone: 'warn' };
  return { text: ACTIVITY[k.state.activity] || 'En ligne', tone: 'ok' };
};

const KioskManager: React.FC<{ restaurantId: string | null }> = ({ restaurantId: restoCaisse }) => {
  // Stand : les bornes sont communes et vivent chez l'hôte, la caisse 2 pilote les mêmes que la caisse 1
  const restaurantId = useStand(restoCaisse)?.hote || restoCaisse;
  const { kiosks, tillAllowed, connected, send, waitRestart, pair, forget, supported } = useKiosks(restaurantId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const [confirm, setConfirm] = useState<KioskCommand | 'forget' | null>(null);
  const [diag, setDiag] = useState<{ id: string; lines: DiagLine[] } | null>(null);
  const [pairId, setPairId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [pairError, setPairError] = useState('');
  const [qrOpen, setQrOpen] = useState(false);

  const k = kiosks.find((x) => x.id === openId) || null;
  const toPair = kiosks.find((x) => x.id === pairId) || null;
  const ready = kiosks.filter((x) => x.paired && x.allowed && x.online && x.state);
  const allPaused = ready.length > 0 && ready.every((x) => x.state!.paused);

  const run = async (targets: KioskView[], cmd: KioskCommand) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(cmd);
    try {
      const results = await Promise.all(targets.map(async (t) => ({ t, ack: await send(t.id, cmd) })));
      results.forEach(({ t, ack }) => {
        if (cmd !== 'diagnose' && cmd !== 'identify') logAction('borne', { details: { borne: t.name, action: LABEL[cmd], resultat: ack.status } });
        if (ack.diag) setDiag({ id: t.id, lines: ack.diag });
        if (ack.status === 'done' && cmd === 'restart' && t.state) {
          toast(`${t.name} · Redémarrage…`);
          void waitRestart(t.id, t.state.session).then((ok) => {
            if (ok) toast.success(`${t.name} · Redémarrée`);
            else toast.error(`${t.name} · N'a pas redémarré`, { duration: 10000 });
          });
          return;
        }
        const text = `${t.name} · ${ack.message || LABEL[cmd]}`;
        if (ack.status === 'done') { if (cmd !== 'diagnose') toast.success(text); }
        else if (ack.status === 'waiting') toast(text);
        else toast.error(text);
      });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };
  const ask = (cmd: KioskCommand) => { if (CONFIRM.includes(cmd)) setConfirm(cmd); else if (k) void run([k], cmd); };
  const row = (cmd: KioskCommand, danger = false) => (
    <StudioRow key={cmd} label={LABEL[cmd]} value={busy === cmd ? '…' : undefined} danger={danger} onClick={() => ask(cmd)} />
  );

  const submitPair = async () => {
    if (!toPair || code.length !== PAIR_CODE_LENGTH || busyRef.current) return;
    busyRef.current = true;
    setBusy('pair');
    setPairError('');
    try {
      const err = await pair(toPair.id, code);
      if (err) { setPairError(err); return; }
      toast.success(`${toPair.name} associée`);
      logAction('borne', { details: { borne: toPair.name, action: 'Association' } });
      setPairId(null);
      setCode('');
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  if (!supported) return <StudioNote tone="warn">Version trop ancienne</StudioNote>;

  return (
    <>
      {ready.length > 1 && (
        <div className="grid grid-cols-2 gap-3">
          <StudioButton active={allPaused} disabled={!!busy} onClick={() => run(ready, allPaused ? 'resume' : 'pause')}>{allPaused ? 'Tout remettre' : 'Tout en borne-out'}</StudioButton>
          <StudioButton disabled={!!busy} onClick={() => run(ready, 'update')}>{busy === 'update' ? '…' : 'Tout mettre à jour'}</StudioButton>
        </div>
      )}

      {kiosks.length > 0 ? (
        <StudioCard>
          {kiosks.map((x) => {
            const st = status(x);
            return (
              <StudioRow
                key={x.id}
                label={x.name}
                value={st.text}
                tone={st.tone}
                onClick={() => { if (x.paired && x.online && !x.allowed) setQrOpen(true); else if (x.paired) { setOpenId(x.id); setDiag(null); } else { setPairId(x.id); setCode(''); setPairError(''); } }}
              />
            );
          })}
        </StudioCard>
      ) : (
        <StudioNote>{connected ? 'Aucune borne allumée' : 'Connexion…'}</StudioNote>
      )}

      <StudioCard>
        <StudioRow label="Cette caisse" value={tillAllowed ? 'Autorisée' : connected ? 'À autoriser' : 'Connexion…'} tone={tillAllowed ? 'ok' : connected ? 'warn' : 'idle'} onClick={() => setQrOpen(true)} />
      </StudioCard>

      <StudioSheet open={qrOpen} zIndex={SHEET_Z} title={tillAllowed ? 'Caisse autorisée' : 'Autoriser cette caisse'} subtitle="À scanner dans l'admin" onClose={() => setQrOpen(false)}>
        <DeviceQr base="https://borne1313.vercel.app" type="pos" id={tillId()} name={tillName()} resto={restaurantId} className="w-full max-w-[320px] aspect-square mx-auto rounded-[22px] bg-white" />
      </StudioSheet>

      {/* Une borne */}
      <StudioSheet open={!!k && !confirm} zIndex={SHEET_Z} wide title={k?.name} subtitle={k ? status(k).text : ''} onClose={() => { setOpenId(null); setDiag(null); }}>
        {k?.state && k.allowed && (
          <>
            <StudioCard>
              <StudioRow
                label="Borne-out"
                value={busy === 'pause' || busy === 'resume' ? '…' : undefined}
                toggle={{ checked: k.state.paused, onChange: () => run([k], k.state!.paused ? 'resume' : 'pause') }}
              />
            </StudioCard>
            <StudioCard>
              {row('diagnose')}
              {row('identify')}
              {row('print-test')}
              {k.state.pendingOrders > 0 && <StudioRow label={LABEL['flush-orders']} value={`${k.state.pendingOrders}`} tone="warn" onClick={() => ask('flush-orders')} />}
            </StudioCard>
          </>
        )}
        {k?.state && diag?.id === k.id && (
          <div>
            <StudioSectionTitle>Diagnostic</StudioSectionTitle>
            <StudioCard>
              {diag.lines.map((l, i) => <StudioRow key={i} label={String(l.label)} value={String(l.value)} tone={l.tone === 'idle' ? undefined : l.tone} />)}
            </StudioCard>
          </div>
        )}
        {k?.state && k.allowed && (
          <StudioCard>
            <StudioRow
              label={LABEL.update}
              value={busy === 'update' ? '…' : k.state.update === 'available' ? 'Nouvelle version' : k.state.update === 'ok' ? 'À jour' : undefined}
              tone={k.state.update === 'available' ? 'warn' : k.state.update === 'ok' ? 'ok' : undefined}
              onClick={() => ask('update')}
            />
            {row('reload')}
            {row('refresh-app')}
            {k.state.platform !== 'web' && k.state.can?.restart !== false && row('restart')}
            {k.state.platform === 'windows' && k.state.can?.shutdown !== false && row('shutdown', true)}
            {k.state.platform === 'windows' && k.state.can?.restart === false && <StudioRow label="Redémarrer, éteindre" value="Exe à mettre à jour" tone="warn" />}
          </StudioCard>
        )}
        {k && !k.admin && (
          <StudioCard>
            <StudioRow label="Retirer de la caisse" danger onClick={() => setConfirm('forget')} />
          </StudioCard>
        )}
      </StudioSheet>

      {/* Confirmation */}
      <StudioSheet
        open={!!k && !!confirm}
        zIndex={SHEET_Z}
        title={confirm === 'forget' ? `Retirer ${k?.name || ''} ?` : confirm ? `${LABEL[confirm]} ${k?.name || ''} ?` : ''}
        subtitle={confirm === 'shutdown' ? 'Rallumage sur place' : confirm && confirm !== 'forget' ? 'Attend la fin du client' : undefined}
        onClose={() => setConfirm(null)}
        footer={
          <>
            <StudioButton onClick={() => setConfirm(null)}>Annuler</StudioButton>
            <StudioButton
              variant={confirm === 'shutdown' || confirm === 'forget' ? 'danger' : 'primary'}
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                if (!k || !c) return;
                if (c === 'forget') { forget(k.id); setOpenId(null); } else void run([k], c);
              }}
            >
              {confirm === 'forget' ? 'Retirer' : confirm ? LABEL[confirm] : ''}
            </StudioButton>
          </>
        }
      />

      {/* Association */}
      <StudioSheet
        open={!!pairId}
        zIndex={SHEET_Z}
        title={`Associer ${toPair?.name || 'la borne'}`}
        subtitle="Borne : Réglages › Caisses › Associer"
        onClose={() => setPairId(null)}
        footer={
          <>
            <StudioButton onClick={() => setPairId(null)}>Annuler</StudioButton>
            <StudioButton variant="primary" disabled={code.length !== PAIR_CODE_LENGTH || busy === 'pair'} onClick={submitPair}>{busy === 'pair' ? '…' : 'Associer'}</StudioButton>
          </>
        }
      >
        <StudioKeypad
          value={code}
          length={PAIR_CODE_LENGTH}
          onDigit={(d) => { setCode((c) => cleanCode(c + d)); setPairError(''); }}
          onClear={() => setCode('')}
          onBack={() => setCode((c) => c.slice(0, -1))}
        />
        {pairError && <StudioNote tone="danger">{pairError}</StudioNote>}
      </StudioSheet>
    </>
  );
};

export default KioskManager;
