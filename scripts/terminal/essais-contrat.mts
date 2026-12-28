// Essais du contrat commun contre le faux terminal. FICHIER IDENTIQUE dans la borne et la caisse.
import net from 'node:net';
import { encaisser, type Connecteur, type Demande, type Resultat } from '../../src/lib/terminal/contrat';
import { coder, decoder, ouvrirFauxTerminal, type Cas, type FauxTerminal } from './faux-terminal.mts';

export type Egal = (quoi: string, recu: unknown, attendu: unknown) => void;

/** Connecteur d'essai : le strict nécessaire pour parler au faux terminal */
export const connecteurEssai = (t: FauxTerminal, plus: Partial<Connecteur> = {}): Connecteur => {
  let couper: (() => void) | null = null;
  return {
    famille: 'essai', id: String(t.port), nom: 'Faux terminal',
    payer: (d: Demande) => new Promise<Resultat>((resolve) => {
      const lien = net.connect(t.port, '127.0.0.1');
      let envoye = false, recu = '', fini = false;
      const rendre = (r: Resultat) => { if (fini) return; fini = true; couper = null; lien.destroy(); resolve(r); };
      const perdu = () => rendre(envoye
        ? { success: false, status: 'UNKNOWN', message: 'Réponse perdue.' }
        : { success: false, status: 'HARDWARE_ERROR', message: 'Terminal éteint.' });
      couper = () => rendre({ success: false, status: 'UNKNOWN', message: 'Annulation non confirmée.' });
      lien.on('connect', () => {
        envoye = true;
        lien.write(coder({ CZ: '0300', CJ: '012345678901', CA: '01', CE: '978', BA: '0', CD: '0', CB: String(d.centimes).padStart(2, '0') }));
        d.onTx?.(d.reference);
      });
      lien.on('data', (b) => {
        recu += b.toString('ascii');
        const r = decoder(recu);
        if (!r?.AE) return;
        if (r.AE === '10') rendre({ success: true, status: 'SUCCESS', message: 'Paiement accepté.', txCode: r.AC, centimes: Number(r.CB) });
        else if (r.AF === '04') rendre({ success: false, status: 'HARDWARE_ERROR', message: 'Terminal occupé.' });
        else rendre({ success: false, status: r.AF === '02' ? 'CANCELLED' : 'FAILED', message: 'Non débité.', rienDebite: true });
      });
      lien.on('error', perdu).on('close', perdu);
    }),
    annuler: () => { if (!couper) return false; couper(); return true; },
    ...plus,
  };
};

export const essaisContrat = async (egal: Egal) => {
  const jouer = async (cas: Cas, plus: Partial<Connecteur> = {}) => {
    const t = await ouvrirFauxTerminal(cas);
    const r = await encaisser(connecteurEssai(t, plus), { centimes: 1250, reference: 'R1' });
    await t.fermer();
    // La règle d'argent : dès que la carte est débitée, jamais « refusé », « annulé » ni « pas pris »
    const total = t.debits.reduce((a, b) => a + b, 0);
    if (total) egal(`${cas} : un débit n'est jamais nié`, r.success || r.status === 'UNKNOWN', true);
    if (r.success) egal(`${cas} : payé = débité du bon montant`, total, 1250);
    egal(`${cas} : carte demandée une seule fois`, t.demandes, 1);
    return r.status;
  };
  egal('payé', await jouer('paye'), 'SUCCESS');
  egal('refusé', await jouer('refuse'), 'FAILED');
  egal('croix rouge', await jouer('annule'), 'CANCELLED');
  egal('lent', await jouer('lent'), 'SUCCESS');
  egal('réponse en morceaux', await jouer('morceaux'), 'SUCCESS');
  egal('coupure après le débit', await jouer('coupe'), 'UNKNOWN');
  egal('mauvais montant', await jouer('montant'), 'UNKNOWN');
  egal('réponse illisible', await jouer('illisible'), 'UNKNOWN');
  egal('muet : annulé au bout du délai', await jouer('muet', { delaiMs: 200 }), 'UNKNOWN');
  egal('muet, impossible à annuler', await jouer('muet', { delaiMs: 200, annuler: () => false }), 'TIMEOUT');

  // Délai dépassé mais le client a payé entre-temps : c'est la réponse du terminal qui compte
  const t = await ouvrirFauxTerminal('lent');
  let prevenu = 0;
  const tard = await encaisser(connecteurEssai(t, { delaiMs: 100, annuler: () => true }), { centimes: 500, reference: 'R2' }, () => { prevenu++; });
  egal('payé pendant l’annulation', [tard.status, prevenu, t.debits], ['SUCCESS', 1, [500]]);

  // Deux appuis, ou deux écrans : un seul paiement
  t.debits = []; t.demandes = 0;
  const c = connecteurEssai(t);
  const deux = await Promise.all([encaisser(c, { centimes: 700, reference: 'A' }), encaisser(c, { centimes: 700, reference: 'B' })]);
  egal('double appui', [deux.map((r) => r.status), t.debits], [['SUCCESS', 'HARDWARE_ERROR'], [700]]);
  egal('libre ensuite', (await encaisser(c, { centimes: 700, reference: 'C' })).status, 'SUCCESS');

  // Deux appareils sur le même terminal : c'est le terminal qui refuse le second
  t.debits = [];
  const autre = connecteurEssai(t, { id: 'autre-appareil' });
  const partage = await Promise.all([encaisser(c, { centimes: 300, reference: 'D' }), encaisser(autre, { centimes: 400, reference: 'E' })]);
  egal('terminal partagé', [partage.map((r) => r.status).sort(), t.debits.length], [['HARDWARE_ERROR', 'SUCCESS'], 1]);
  await t.fermer();

  egal('terminal éteint', (await encaisser(c, { centimes: 700, reference: 'F' })).status, 'HARDWARE_ERROR');
  let demande = 0;
  const muet: Connecteur = { ...c, payer: async () => { demande++; throw new Error('panne'); } };
  for (const centimes of [0, -5, 12.5, NaN, Infinity]) egal(`montant ${centimes}`, (await encaisser(muet, { centimes, reference: 'G' })).status, 'HARDWARE_ERROR');
  egal('montant faux : rien envoyé', demande, 0);
  egal('panne du connecteur : doute', (await encaisser(muet, { centimes: 700, reference: 'H' })).status, 'UNKNOWN');
  const menteur: Connecteur = { ...c, payer: async () => ({ success: true, status: 'FAILED', message: '' }) };
  egal('réponse contradictoire : doute', (await encaisser(menteur, { centimes: 700, reference: 'I' })).status, 'UNKNOWN');
};
