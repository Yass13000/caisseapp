// Essais du connecteur Caisse-AP à travers le vrai passage Windows (electron/tuyau.cjs), contre le faux terminal.
// FICHIER IDENTIQUE dans la borne et la caisse.
import net from 'node:net';
import { createRequire } from 'node:module';
import { encaisser } from '../../src/lib/terminal/contrat';
import { adresseLocale, caisseAp, choisirTerminalReseau, demandeDebit, lireChamps, terminalReseau, verifierLiaison } from '../../src/lib/terminal/caisseAp';
import { ouvrirFauxTerminal, type Cas } from './faux-terminal.mts';
import type { Egal } from './essais-contrat.mts';

const tuyauWindows = createRequire(`${process.cwd()}/`)('./electron/tuyau.cjs');

export const essaisCaisseAp = async (egal: Egal) => {
  const g = globalThis as any;
  g.window ??= {};
  const avant = g.window.electronAPI;
  const relier = (terminalReseau: unknown) => { g.window.electronAPI = { ...avant, terminalReseau }; };
  let n = 0;
  const payer = (port: number, centimes = 1250) => encaisser(caisseAp({ hote: '127.0.0.1', port, nom: 'TPE' }), { centimes, reference: `AP-${++n}` });

  egal('demande de 12,50 €', demandeDebit(1250), 'CZ0040300CA00201CB0041250CD0010CE003978');
  egal('demande de 5 centimes', lireChamps(demandeDebit(5))?.CB, '05');
  egal('message coupé', lireChamps('AE00210CB0041'), null);
  egal('adresses', ['192.168.1.50', '10.0.0.4', '172.20.1.1', '8.8.8.8', '172.32.0.1', '192.168.1.999', 'tpe.fr', ''].map(adresseLocale), [true, true, true, false, false, false, false, false]);

  egal('application ancienne : rien demandé', (await payer(1)).status, 'HARDWARE_ERROR');
  relier(tuyauWindows);

  const attendu: [Cas, string][] = [['paye', 'SUCCESS'], ['refuse', 'FAILED'], ['annule', 'FAILED'], ['lent', 'SUCCESS'], ['coupe', 'UNKNOWN'], ['montant', 'UNKNOWN'], ['illisible', 'UNKNOWN'], ['morceaux', 'SUCCESS']];
  for (const [cas, statut] of attendu) {
    const t = await ouvrirFauxTerminal(cas);
    const r = await payer(t.port);
    await t.fermer();
    const total = t.debits.reduce((a, b) => a + b, 0);
    egal(`Caisse-AP ${cas}`, r.status, statut);
    egal(`Caisse-AP ${cas} : carte demandée une fois`, t.demandes, 1);
    if (total) egal(`Caisse-AP ${cas} : débit jamais nié`, r.success || r.status === 'UNKNOWN', true);
    else egal(`Caisse-AP ${cas} : jamais payé sans débit`, r.success, false);
  }

  const t = await ouvrirFauxTerminal('paye');
  egal('liaison vérifiée', [(await verifierLiaison('127.0.0.1', t.port)).ok, t.demandes], [true, 0]);
  egal('adresse d’internet refusée', (await verifierLiaison('8.8.8.8', 8888)).ok, false);

  // Deux écrans du même appareil : un seul envoi
  t.cas = 'lent';
  const [a, b] = await Promise.all([
    encaisser({ ...caisseAp({ hote: '127.0.0.1', port: t.port, nom: 'A' }), id: 'a' }, { centimes: 300, reference: 'dbl-1' }),
    encaisser({ ...caisseAp({ hote: '127.0.0.1', port: t.port, nom: 'B' }), id: 'b' }, { centimes: 400, reference: 'dbl-2' }),
  ]);
  egal('deux écrans : un seul débit', [[a.status, b.status].sort(), t.debits.length], [['HARDWARE_ERROR', 'SUCCESS'], 1]);

  // Page rechargée pendant le paiement : la réponse gardée par l'application est retrouvée, rien n'est renvoyé
  t.debits = [];
  await tuyauWindows.ouvrir({ id: 'recharge', hote: '127.0.0.1', port: t.port, donnees: demandeDebit(910), delaiMs: 1000 });
  egal('demande répétée : pas renvoyée', (await tuyauWindows.ouvrir({ id: 'recharge', hote: '127.0.0.1', port: t.port, donnees: demandeDebit(910), delaiMs: 1000 })).envoye, true);
  const repris = await encaisser(caisseAp({ hote: '127.0.0.1', port: t.port, nom: 'TPE' }), { centimes: 910, reference: 'autre', reprise: 'recharge' });
  egal('reprise après rechargement', [repris.status, t.debits], ['SUCCESS', [910]]);

  // Le passage tombe en panne : à l'envoi comme à la lecture, on doute
  relier({ ...tuyauWindows, ouvrir: async () => { throw new Error('panne'); } });
  egal('panne à l’envoi', (await payer(t.port)).status, 'UNKNOWN');
  t.cas = 'paye';
  relier({ ...tuyauWindows, lire: async () => { throw new Error('panne'); } });
  egal('panne à la lecture', (await payer(t.port)).status, 'UNKNOWN');
  relier(tuyauWindows);
  await t.fermer();
  egal('terminal éteint : rien parti', (await payer(t.port)).status, 'HARDWARE_ERROR');

  // Le montant arrive après le résultat : on l'attend, pour comparer
  const tardif = net.createServer((l) => { l.on('error', () => {}).once('data', () => { l.write('AE00210'); setTimeout(() => l.write('CB0049999'), 80); }); });
  await new Promise<void>((f) => tardif.listen(0, '127.0.0.1', f));
  egal('montant différent arrivé en second', (await payer((tardif.address() as net.AddressInfo).port)).status, 'UNKNOWN');
  tardif.close();

  // Réglage de l'appareil
  egal('pas de terminal par défaut', terminalReseau(), null);
  choisirTerminalReseau({ hote: '192.168.1.50', port: 8888, nom: 'TPE' });
  egal('terminal gardé', terminalReseau(), { hote: '192.168.1.50', port: 8888, nom: 'TPE' });
  choisirTerminalReseau(null);
  g.window.electronAPI = avant;
};
