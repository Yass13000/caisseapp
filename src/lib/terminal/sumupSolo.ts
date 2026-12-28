// Connecteur SumUp Solo piloté par internet : envoie le montant, suit le terminal, rend le résultat.
import { SoloError, getSoloStatus, startSoloCheckout, terminateSoloCheckout } from '@/services/sumupSolo';
import type { Connecteur, Demande, Relecture, Resultat } from './contrat';

// Le Solo ne remonte pas toujours son écran (état vide) : on se fie au statut de la transaction SumUp.
// Le Solo abandonne seul un paiement non présenté au bout d'environ 60 s (statut FAILED).
const POLL_MS = 2000;
const MAX_WAIT_MS = 4 * 60 * 1000;       // au-delà : résultat inconnu
const NEVER_STARTED_MS = 75 * 1000;      // aucune transaction créée sur le TPE : on arrête et on relit avant de conclure
const CANCEL_GRACE_MS = 30 * 1000;       // après annulation, délai pour que SumUp donne le statut final
// Annulé sur le TPE (croix rouge) : SumUp ne crée aucune transaction, le TPE revient juste au repos.
// Mais « aucune transaction » se lit aussi quand SumUp n'a pas répondu à la recherche : ce n'est PAS une preuve.
// On n'affirme « aucun montant encaissé » que sur un statut final de SumUp (ou lookup = 'none' si le serveur le donne).
const IDLE_WITHOUT_TX_MS = 15 * 1000;
const LOST_CONNECTION_MS = 45 * 1000;

const PAS_PRIS = 'Regardez le TPE : s\'il affiche « Paiement accepté », validez à la main. Sinon, ';
const RIEN = 'Aucun montant n\'a été encaissé.';

const inconnu = (message: string, detail: string, verifiable = true): Resultat =>
  ({ success: false, status: 'UNKNOWN', message, detail, verifiable });
const annule = (rienDebite = false): Resultat => ({ success: false, status: 'CANCELLED', message: 'Paiement annulé', rienDebite });
const annuleSurTpe = (): Resultat => ({ success: false, status: 'FAILED', message: 'Paiement annulé sur le TPE', detail: RIEN, rienDebite: true });

export const sumupSolo = (id: string, nom: string): Connecteur => {
  let annuleA = 0;          // annulation demandée à…
  let annulationPrise = false; // le TPE attendait la carte et SumUp a pris l'annulation

  const payer = async (d: Demande): Promise<Resultat> => {
    const vivant = () => d.vivant?.() !== false;
    annuleA = 0;
    annulationPrise = false;

    let txId = d.reprise || '';
    if (!txId) {
      try {
        txId = (await startSoloCheckout(id, d.centimes, d.libelle || '', d.reference)).client_transaction_id;
      } catch (err) {
        const e = err as SoloError;
        // Réseau : la demande est peut-être arrivée au TPE, on ne relance pas à l'aveugle
        return e.network
          ? inconnu('Connexion perdue pendant l\'envoi', 'Regardez le TPE : s\'il demande la carte, laissez le client payer puis validez. Sinon, réessayez.', false)
          : { success: false, status: 'HARDWARE_ERROR', message: 'Le TPE n\'a pas pris le paiement', detail: e.message };
      }
    }
    if (!vivant()) return annule();
    d.onTx?.(txId);

    const startedAt = Date.now();
    let failingSince = 0;
    let sawWaiting = false;   // le TPE a affiché le paiement (attente carte, code…)
    let idleSince = 0;        // depuis quand le TPE est revenu au repos sans transaction
    let stopSent = false;     // paiement jamais démarré : arrêt envoyé au TPE, dernière lecture en cours

    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (!vivant()) return annule();

      let status;
      try {
        status = await getSoloStatus(id, txId);
        failingSince = 0;
      } catch {
        if (!failingSince) failingSince = Date.now();
        if (Date.now() - failingSince > LOST_CONNECTION_MS) {
          return inconnu('Connexion perdue', 'Impossible de lire le résultat. Touchez Vérifier quand la connexion revient, ou regardez le TPE : s\'il affiche « Paiement accepté », validez à la main.');
        }
        d.onDetail?.('Connexion instable, nouvelle tentative…');
        continue;
      }
      if (!vivant()) return annule();
      d.onDetail?.('');

      if (status.result === 'successful') {
        return { success: true, status: 'SUCCESS', message: 'Paiement accepté', txCode: status.transaction?.code || null };
      }
      if (status.result === 'failed' || status.result === 'cancelled') {
        // Statut final donné par SumUp pour ce paiement : preuve que rien n'a été débité
        if (annuleA) return annule(true);
        return status.result === 'cancelled' ? annuleSurTpe()
          : { success: false, status: 'FAILED', message: 'Paiement non abouti', detail: `Carte refusée ou délai dépassé sur le TPE. ${RIEN}`, rienDebite: true };
      }

      // Toujours en cours : seul le statut final de SumUp fait foi
      // lookup : champ prévu côté serveur ('none' = SumUp répond « introuvable », 'error' = SumUp n'a pas répondu).
      // Absent aujourd'hui : « aucune transaction » reste alors un doute, jamais une preuve.
      const lookup = (status as { lookup?: string }).lookup;
      const hasTx = Boolean(status.transaction);
      const waiting = Boolean(status.reader.state && status.reader.state !== 'IDLE');
      if (waiting) { sawWaiting = true; idleSince = 0; }
      else if (sawWaiting && !hasTx && status.reader.online && lookup !== 'error') { if (!idleSince) idleSince = Date.now(); }
      // Paiement pris par le TPE : transaction créée, ou TPE en attente de carte / code
      const started = hasTx || waiting || sawWaiting;

      // Revenu au repos sans transaction visible : annulé sur le TPE, ou paiement que SumUp ne montre pas encore
      if (idleSince && Date.now() - idleSince > IDLE_WITHOUT_TX_MS) {
        // Annulation demandée par la caisse ET prise par le TPE qui attendait la carte : acquise
        if (annuleA && annulationPrise) return annule();
        if (lookup === 'none') return annuleA ? annule(true) : annuleSurTpe();
        return inconnu('Paiement à vérifier', `Le TPE est revenu au repos et aucun paiement n'a été trouvé. ${PAS_PRIS}réessayez.`);
      }
      if (annuleA) {
        // TPE joignable, jamais passé en attente de carte, aucune transaction : annulation acquise
        if (!started && status.reader.online && lookup !== 'error' && Date.now() - annuleA > 8000) return annule();
        if (Date.now() - annuleA > CANCEL_GRACE_MS) return inconnu('Annulation non confirmée', `${PAS_PRIS}choisissez un autre moyen.`);
        continue;
      }

      d.onMessage?.(idleSince ? 'Lecture du résultat…' : started ? 'Présentez la carte sur le TPE' : 'Envoi au TPE…');

      if (stopSent && !started) {
        // Arrêt envoyé, puis une dernière lecture : toujours rien. Aucune preuve dans un sens ou dans l'autre.
        return inconnu('Le TPE n\'a pas démarré le paiement', 'Aucun paiement trouvé. Vérifiez que le TPE est allumé et connecté. S\'il affiche « Paiement accepté », validez à la main.');
      }
      if (!started && Date.now() - startedAt > NEVER_STARTED_MS) {
        // On attend la fin de l'arrêt, puis on relit le statut une dernière fois avant de conclure
        stopSent = true;
        try { await terminateSoloCheckout(id); } catch { /* la dernière lecture tranche */ }
        continue;
      }
      if (Date.now() - startedAt > MAX_WAIT_MS) return inconnu('Pas de réponse du TPE', `${PAS_PRIS}réessayez.`);
    }
  };

  const annuler = (): boolean => {
    annuleA = Date.now();
    terminateSoloCheckout(id)
      .then((res) => { if (res?.accepted) annulationPrise = true; })
      .catch(() => { /* le suivi conclut */ });
    return true;
  };

  const relire = async ({ tx }: { tx?: string }): Promise<Relecture> => {
    if (!tx) return { etat: 'inconnu' };
    let s;
    try { s = await getSoloStatus(id, tx); } catch { return { etat: 'inconnu' }; }
    if (s.result === 'successful') return { etat: 'paye', code: s.transaction?.code || null };
    if (s.result === 'failed') return { etat: 'rien', message: 'Paiement non abouti' };
    if (s.result === 'cancelled') return { etat: 'rien', message: 'Paiement annulé sur le TPE' };
    if (s.transaction) return { etat: 'en_cours' };
    const lookup = (s as { lookup?: string }).lookup;
    if (lookup === 'error') return { etat: 'inconnu' };
    return { etat: lookup === 'none' ? 'rien' : 'introuvable', message: 'Aucun paiement trouvé' };
  };

  return { famille: 'sumup-solo', id, nom, payer, annuler, relire };
};
