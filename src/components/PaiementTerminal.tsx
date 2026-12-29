// Paiement par carte sur le terminal de la caisse, quel qu'il soit (src/lib/terminal) : l'écran du caissier.
// La commande n'est marquée payée par la caisse QUE si cette fenêtre répond « ok ».
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, CreditCard, Loader2, RefreshCw, WifiOff, XCircle } from 'lucide-react';
import { encaisser, type Connecteur, type Relecture } from '@/lib/terminal';

export interface PaiementTermine {
  ok: boolean;
  /** Code de transaction (absent si validé à la main) */
  code?: string | null;
  manual?: boolean;
}

interface Props {
  terminal: Connecteur;
  amountCents: number;
  description: string;
  onDone: (outcome: PaiementTermine) => void;
}

type Phase =
  | 'sending'      // envoi du montant au TPE
  | 'waiting'      // le TPE attend le client
  | 'cancelling'   // annulation demandée
  | 'success'
  | 'declined'     // refusé / annulé : on peut réessayer
  | 'error'        // le TPE n'a pas pris le paiement
  | 'unknown';     // résultat impossible à connaître (réseau) : la caissière tranche en regardant le TPE

const euros = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;

const PaiementTerminal = ({ terminal, amountCents, description, onDone }: Props) => {
  const [phase, setPhase] = useState<Phase>('sending');
  const [message, setMessage] = useState('Envoi au TPE…');
  const [detail, setDetail] = useState('');
  const [confirmManual, setConfirmManual] = useState(false);
  const [confirmRetry, setConfirmRetry] = useState(false); // terminal impossible à relire : le caissier dit que rien n'est passé

  const [checking, setChecking] = useState(false);
  const [canVerify, setCanVerify] = useState(false);

  const runRef = useRef(0);          // chaque tentative a son numéro : une ancienne boucle s'arrête seule
  const doneRef = useRef(false);
  const txRef = useRef('');          // dernier paiement envoyé au TPE : relu avant tout nouveau débit
  const provenRef = useRef(false);   // preuve que rien n'a été débité pour txRef
  const checkingRef = useRef(false);

  const finish = useCallback((outcome: PaiementTermine) => {
    if (doneRef.current) return;
    doneRef.current = true;
    runRef.current++;
    onDone(outcome);
  }, [onDone]);

  // resumeTxId : reprend le suivi d'un paiement déjà envoyé (aucun nouveau débit)
  const start = useCallback(async (resumeTxId?: string) => {
    const run = ++runRef.current;
    const alive = () => run === runRef.current && !doneRef.current;
    setConfirmManual(false);
    setConfirmRetry(false);
    setCanVerify(false);
    setDetail('');
    setPhase('sending');
    setMessage('Envoi au TPE…');

    const r = await encaisser(terminal, {
      centimes: amountCents,
      reference: `pos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      libelle: description,
      reprise: resumeTxId,
      vivant: alive,
      onTx: (tx) => {
        if (!alive()) return;
        if (tx !== txRef.current) provenRef.current = false;
        txRef.current = tx;
        setPhase('waiting');
        setMessage(resumeTxId ? 'Paiement en cours sur le TPE' : 'Présentez la carte sur le TPE');
      },
      onMessage: (m) => { if (alive()) setMessage(m); },
      onDetail: (d) => { if (alive()) setDetail(d); },
    });
    if (!alive()) return;
    if (r.rienDebite) provenRef.current = true;

    if (r.success) {
      setPhase('success');
      setMessage('Paiement accepté');
      setDetail('');
      setTimeout(() => finish({ ok: true, code: r.txCode || null }), 900);
      return;
    }
    if (r.status === 'CANCELLED') { finish({ ok: false }); return; }
    setPhase(r.status === 'UNKNOWN' ? 'unknown' : r.status === 'FAILED' ? 'declined' : 'error');
    setCanVerify(Boolean(r.verifiable));
    setMessage(r.message);
    setDetail(r.detail || '');
  }, [terminal, amountCents, description, finish]);

  // Relit le dernier paiement envoyé au TPE. « Vérifier » : ne relance rien.
  // « Réessayer » (thenRetry) : un nouveau débit ne part que si le terminal ne montre ni succès ni paiement en cours.
  const checkPrevious = useCallback(async (thenRetry: boolean) => {
    if (checkingRef.current || doneRef.current) return;
    // Verrou tenu jusqu'à la fin du suivi lancé : deux appuis rapides n'envoient pas deux paiements
    checkingRef.current = true;
    const launch = (resumeTxId?: string) => { start(resumeTxId).finally(() => { checkingRef.current = false; }); };
    const txId = txRef.current;
    if (!txId || provenRef.current) {
      if (thenRetry) launch(); else checkingRef.current = false;
      return;
    }
    if (!terminal.relire) {
      checkingRef.current = false;
      if (thenRetry) setConfirmRetry(true);
      return;
    }
    setChecking(true);
    setConfirmManual(false);
    setMessage('Lecture du paiement…');
    setDetail('');
    const run = runRef.current;
    const lu: Relecture = await terminal.relire({ reference: '', tx: txId, debut: 0 })
      .catch(() => ({ etat: 'inconnu' as const }));
    if (doneRef.current || run !== runRef.current) { checkingRef.current = false; return; }
    setChecking(false);

    if (lu.etat === 'paye') {
      setPhase('success');
      setMessage('Paiement accepté');
      setDetail('');
      setTimeout(() => finish({ ok: true, code: lu.code || null }), 900);
      return;
    }
    if (lu.etat === 'en_cours') {
      // On reprend son suivi, sans rien renvoyer au TPE
      launch(txId);
      return;
    }
    if (lu.etat === 'inconnu') {
      // Lecture impossible : aucun nouveau débit tant que le paiement précédent n'a pas pu être relu
      checkingRef.current = false;
      setPhase('unknown');
      setCanVerify(true);
      setMessage('Lecture impossible');
      setDetail('Le paiement précédent n\'a pas pu être relu. Vérifiez la connexion, puis touchez Vérifier. Si le TPE affiche « Paiement accepté », validez à la main.');
      return;
    }
    if (lu.etat === 'rien') provenRef.current = true;
    if (thenRetry) { launch(); return; }
    checkingRef.current = false;
    if (lu.etat === 'rien') {
      setCanVerify(false);
      setPhase('declined');
      setMessage(lu.message || 'Paiement non abouti');
      setDetail('Aucun montant n\'a été encaissé.');
      return;
    }
    setPhase('unknown');
    setCanVerify(true);
    setMessage('Aucun paiement trouvé');
    setDetail('Aucun paiement n\'est visible pour l\'instant. Regardez le TPE : s\'il affiche « Paiement accepté », validez à la main. Sinon, réessayez.');
  }, [terminal, start, finish]);

  useEffect(() => {
    start();
    return () => { runRef.current++; };
  }, [start]);

  const cancel = () => {
    if (phase === 'sending') return;
    if (phase !== 'waiting') { finish({ ok: false }); return; }
    if (terminal.consigneAnnulation) { setDetail(terminal.consigneAnnulation); return; }
    setPhase('cancelling');
    setMessage('Annulation sur le TPE…');
    terminal.annuler(); // l'issue arrive par le suivi en cours
  };

  const busy = phase === 'sending' || phase === 'waiting' || phase === 'cancelling' || checking;
  const Icon = phase === 'success' ? CheckCircle2
    : phase === 'declined' || phase === 'error' ? XCircle
    : phase === 'unknown' ? WifiOff
    : CreditCard;
  const tone = phase === 'success' ? 'text-emerald-500'
    : phase === 'declined' || phase === 'error' ? 'text-red-500'
    : phase === 'unknown' ? 'text-amber-500'
    : 'text-blue-600';

  return createPortal(
    <div className="fixed inset-0 z-[9999999] bg-slate-900/80 flex items-center justify-center p-4 font-helvetica select-none" role="dialog" aria-modal="true" aria-label="Paiement par carte">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl overflow-hidden">
        <div className="px-6 pt-8 pb-6 flex flex-col items-center text-center gap-4">
          <div className={`relative h-20 w-20 rounded-full bg-slate-50 flex items-center justify-center ${tone}`}>
            <Icon className="h-10 w-10" />
            {busy && <Loader2 className="absolute -inset-1 h-[88px] w-[88px] animate-spin text-blue-600/40" strokeWidth={1.2} />}
          </div>
          <div className="text-5xl font-black text-slate-900 tabular-nums tracking-tight">{euros(amountCents)}</div>
          <div className="text-xs font-bold uppercase tracking-wider text-slate-400">{terminal.nom}</div>
          <div className="text-xl font-black text-slate-800 leading-tight" aria-live="polite">{message}</div>
          {detail && <p className="text-sm font-bold text-slate-500 leading-snug">{detail}</p>}
        </div>

        <div className="p-4 bg-slate-50 border-t border-slate-100 flex flex-col gap-2">
          {(phase === 'waiting' || phase === 'cancelling' || phase === 'sending') && (
            <button
              type="button"
              onClick={cancel}
              disabled={phase !== 'waiting'}
              className="h-14 rounded-2xl bg-white border-2 border-slate-200 text-slate-700 font-black text-lg active:scale-[0.98] transition disabled:opacity-40"
            >
              Annuler le paiement
            </button>
          )}

          {(phase === 'declined' || phase === 'error' || phase === 'unknown') && !confirmManual && !confirmRetry && (
            <>
              {phase === 'unknown' && canVerify && (
                <button
                  type="button"
                  onClick={() => checkPrevious(false)}
                  disabled={checking}
                  className="h-14 rounded-2xl bg-blue-600 text-white font-black text-lg flex items-center justify-center gap-2 active:scale-[0.98] transition disabled:opacity-40"
                >
                  {checking ? <Loader2 className="h-5 w-5 animate-spin" /> : null} Vérifier
                </button>
              )}
              <button
                type="button"
                onClick={() => checkPrevious(true)}
                disabled={checking}
                className={`h-14 rounded-2xl font-black text-lg flex items-center justify-center gap-2 active:scale-[0.98] transition disabled:opacity-40 ${phase === 'unknown' && canVerify ? 'bg-white border-2 border-slate-200 text-slate-700' : 'bg-blue-600 text-white'}`}
              >
                <RefreshCw className="h-5 w-5" /> Réessayer
              </button>
              <button
                type="button"
                onClick={() => finish({ ok: false })}
                disabled={checking}
                className="h-14 rounded-2xl bg-white border-2 border-slate-200 text-slate-700 font-black text-lg active:scale-[0.98] transition disabled:opacity-40"
              >
                Autre moyen de paiement
              </button>
              {phase === 'unknown' && (
                <button
                  type="button"
                  onClick={() => setConfirmManual(true)}
                  disabled={checking}
                  className="h-12 rounded-2xl text-amber-700 font-black text-sm underline underline-offset-4 disabled:opacity-40"
                >
                  Le TPE affiche « Paiement accepté »
                </button>
              )}
            </>
          )}

          {confirmRetry && (
            <>
              <p className="px-2 pb-1 text-sm font-bold text-slate-600 text-center">
                Regardez le ticket du TPE. Recommencez seulement si {euros(amountCents)} n'ont pas été débités.
              </p>
              <button
                type="button"
                onClick={() => start()}
                className="h-14 rounded-2xl bg-blue-600 text-white font-black text-lg active:scale-[0.98] transition"
              >
                Non débité, réessayer
              </button>
              <button
                type="button"
                onClick={() => setConfirmRetry(false)}
                className="h-14 rounded-2xl bg-white border-2 border-slate-200 text-slate-700 font-black text-lg active:scale-[0.98] transition"
              >
                Retour
              </button>
            </>
          )}

          {confirmManual && (
            <>
              <p className="px-2 pb-1 text-sm font-bold text-slate-600 text-center">
                Confirmez seulement si le TPE affiche bien « Paiement accepté » pour {euros(amountCents)}.
              </p>
              <button
                type="button"
                onClick={() => finish({ ok: true, manual: true })}
                className="h-14 rounded-2xl bg-emerald-600 text-white font-black text-lg active:scale-[0.98] transition"
              >
                Oui, paiement accepté
              </button>
              <button
                type="button"
                onClick={() => setConfirmManual(false)}
                className="h-14 rounded-2xl bg-white border-2 border-slate-200 text-slate-700 font-black text-lg active:scale-[0.98] transition"
              >
                Retour
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default PaiementTerminal;
