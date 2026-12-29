// Essais des terminaux de paiement (src/lib/terminal) : npm run verif:terminal
// Faux terminal et faux SumUp : rien ne sort de l'ordinateur, aucune carte, aucune base.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { essaisContrat } from './terminal/essais-contrat.mts';
import { essaisCaisseAp } from './terminal/essais-caisse-ap.mts';
import { SITUATIONS, accelerer, charger, jusqua, plusTard, sumup } from './terminal/faux-sumup.mts';

const racine = process.cwd();
let faux = 0, justes = 0;
const egal = (quoi: string, recu: unknown, attendu: unknown) => {
  if (JSON.stringify(recu) === JSON.stringify(attendu)) { justes++; return; }
  faux++;
  console.log(`  ✗ ${quoi} : ${JSON.stringify(recu)} au lieu de ${JSON.stringify(attendu)}`);
};

// 1. Fichiers communs. Après un changement voulu : recopier dans l'autre dépôt, puis mettre ici la nouvelle empreinte.
const EMPREINTE = 'a019698d87773e90';
const communs = [...['contrat', 'caisseAp', 'tuyau'].map((f) => `src/lib/terminal/${f}.ts`), 'electron/tuyau.cjs',
  'android/app/src/main/java/com/project1/app/TerminalReseauPlugin.java',
  ...['essais-contrat', 'essais-caisse-ap', 'faux-sumup', 'faux-terminal'].map((f) => `scripts/terminal/${f}.mts`)];
const h = createHash('sha256');
for (const f of communs) h.update(fs.readFileSync(path.join(racine, f)));
egal('fichiers communs à la borne et à la caisse', h.digest('hex').slice(0, 16), EMPREINTE);

// 2. Le contrat, contre un vrai lien réseau
await essaisContrat(egal);
await essaisCaisseAp(egal);

// 3. SumUp Solo rangé dans le contrat
localStorage.setItem('sumup_solo_api_url', 'https://essai.test');
localStorage.setItem('pos_restaurant_id', 'R');
const { encaisser, terminalActif } = await import('../src/lib/terminal');
egal('sans terminal : carte à la main', terminalActif(), null);
localStorage.setItem('sumup_solo_reader_id', 'L1'); localStorage.setItem('sumup_solo_reader_name', 'Comptoir');
accelerer();
const attendu: Record<string, [string, string, boolean, boolean]> = { // statut, message, preuve « rien débité », relisible
  'carte acceptée': ['SUCCESS', 'Paiement accepté', false, false],
  'carte refusée': ['FAILED', 'Paiement non abouti', true, false],
  'annulé et confirmé': ['CANCELLED', 'Paiement annulé', true, false],
  'payé pendant l’annulation': ['SUCCESS', 'Paiement accepté', false, false],
  'annulation sans réponse': ['UNKNOWN', 'Annulation non confirmée', false, true],
  'croix rouge, sans preuve': ['UNKNOWN', 'Paiement à vérifier', false, true],
  'terminal qui ne démarre pas': ['UNKNOWN', 'Le TPE n\'a pas démarré le paiement', false, true],
  'coupure pendant le paiement': ['UNKNOWN', 'Connexion perdue', false, true],
  'petite coupure puis accepté': ['SUCCESS', 'Paiement accepté', false, false],
  'client très long': ['UNKNOWN', 'Pas de réponse du TPE', false, true],
  'coupure à l’envoi': ['UNKNOWN', 'Connexion perdue pendant l\'envoi', false, false],
  'terminal occupé': ['HARDWARE_ERROR', 'Le TPE n\'a pas pris le paiement', false, false],
};
for (const [nom, s] of Object.entries(SITUATIONS)) {
  charger(s);
  const t = terminalActif()!;
  if (s.annulerA) plusTard(s.annulerA, () => { t.annuler(); });
  const r = await jusqua(encaisser(t, { centimes: 910, reference: 'pos-1', libelle: 'Caisse' }));
  egal(nom, [r.status, r.message, Boolean(r.rienDebite), Boolean(r.verifiable)], attendu[nom]);
  egal(`${nom} : un seul envoi, bon montant`, sumup.envois.map((e) => [e.amount_cents, e.reference, e.reader_id, e.description]), [[910, 'pos-1', 'L1', 'Caisse']]);
}

// « Réessayer » reprend le suivi d'un paiement en cours sans rien renvoyer
charger(SITUATIONS['carte acceptée']); sumup.debut = Date.now();
egal('reprise', [(await jusqua(encaisser(terminalActif()!, { centimes: 910, reference: 'pos-2', reprise: 'tx-9' }))).status, sumup.envois.length], ['SUCCESS', 0]);

// Fenêtre fermée : le suivi s'arrête, le terminal se libère
charger(SITUATIONS['client très long']);
let ouvert = true;
plusTard(7000, () => { ouvert = false; });
const debut = Date.now();
await jusqua(encaisser(terminalActif()!, { centimes: 910, reference: 'pos-3', vivant: () => ouvert }));
egal('fenêtre fermée : suivi arrêté', Date.now() - debut < 12_000, true);

const relu = async (etat: any) => { charger({ etat: () => etat }); return (await jusqua(terminalActif()!.relire!({ reference: '', tx: 'tx-1', debut: 0 }))).etat; };
egal('relu : débité', await relu({ result: 'successful' }), 'paye');
egal('relu : refusé', await relu({ result: 'failed' }), 'rien');
egal('relu : en cours', await relu({ tx: true }), 'en_cours');
egal('relu : pas de trace, sans preuve', await relu({}), 'introuvable');
egal('relu : coupure', await relu('coupe'), 'inconnu');

// 4. Carte peut-être débitée sur la borne : note écrite par la borne (offlineOrderQueue.ts), lue par la caisse
const { alerteCarte } = await import('../src/lib/alerteCarte');
egal('note « à vérifier »', alerteCarte("[⚠️ CARTE À VÉRIFIER : 9,10 €, regardez le terminal avant d'encaisser — réf. V0MGXC]"), { type: 'verifier', centimes: 910, ref: 'V0MGXC' });
egal('note « déjà payée », suivie de celle du client', alerteCarte('[⚠️ DÉJÀ PAYÉE PAR CARTE : 1234,50 €, ne pas encaisser — TX9] sans oignon'), { type: 'payee', centimes: 123450, ref: 'TX9' });
egal('les deux notes : le débit certain gagne', alerteCarte("[⚠️ CARTE À VÉRIFIER : 9,10 €, regardez le terminal avant d'encaisser — réf. A1] [⚠️ DÉJÀ PAYÉE PAR CARTE : 9,10 €, ne pas encaisser — TX9]")?.type, 'payee');
for (const n of [null, '', 'je paye par carte', 'carte à vérifier svp', '[⚠️ CARTE DÉBITÉE EN PLUS : 9,10 € à rembourser — TX9]']) egal(`pas d'alerte : ${n}`, alerteCarte(n), null);

if (faux) { console.log(`${faux} faute(s) sur ${justes + faux}`); process.exit(1); }
console.log(`✅ Terminaux : ${justes} essais justes`);
process.exit(0);
