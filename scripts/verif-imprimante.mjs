// Essaie la liaison directe avec une fausse imprimante ticket (aucun matériel, aucune base).
import net from 'node:net';
import { imprimerDirect, etatDirect, envoyerDirect, chercher, adresseDansNom } from '../electron/printing/liaisonDirecte.js';

let ko = 0; let n = 0;
const juste = (nom, ok, vu) => { n++; if (!ok) { ko++; console.log('❌', nom, JSON.stringify(vu)); } };
const TICKET = Buffer.concat([Buffer.from([0x1b, 0x40]), Buffer.alloc(80000, 0x55), Buffer.from([0x1d, 0x56, 0x42, 0x00])]);

/** mode : papier, capot, bientot, muette, sansAccuse, finEnCours, coupe */
const fausse = async (mode = {}, port = 0) => {
  const f = { mode, recu: [], occupee: false, connexions: 0 };
  const attente = [];
  const servir = (s) => {
    f.occupee = true; f.connexions++;
    let octets = 0; const morceaux = [];
    s.on('data', (b) => {
      if (f.mode.muette) return;
      // Ordres seuls (petits paquets) ou ticket
      for (let i = 0; i < b.length; i++) {
        if (b[i] === 0x10 && b[i + 1] === 0x04 && b[i + 2] <= 4) {
          const q = b[i + 2]; i += 2;
          const fini = f.mode.papier || (f.mode.finEnCours && octets > 1000);
          let r = 0x12;
          if (q === 2) r |= (f.mode.capot ? 0x04 : 0) | (fini ? 0x20 : 0);
          if (q === 4) r |= (fini ? 0x60 : 0) | (f.mode.bientot ? 0x0c : 0);
          s.write(Buffer.from([r]));
        } else if (b[i] === 0x1d && b[i + 1] === 0x72) {
          i += 2;
          if (!f.mode.sansAccuse && !f.mode.finEnCours) setTimeout(() => { if (!s.destroyed) s.write(Buffer.from([0x00])); }, f.mode.lente || 50);
        } else { octets++; morceaux.push(b[i]); }
      }
      if (f.mode.coupe && octets > 1000) s.destroy();
    });
    s.on('error', () => {});
    s.on('close', () => { if (octets) f.recu.push(Buffer.from(morceaux)); f.occupee = false; const suite = attente.shift(); if (suite) servir(suite); });
  };
  // Comme les vraies : un seul client servi, les autres patientent
  f.serveur = net.createServer((s) => { if (f.occupee) { attente.push(s); s.on('error', () => {}); s.on('close', () => { const i = attente.indexOf(s); if (i >= 0) attente.splice(i, 1); }); } else servir(s); });
  await new Promise((r) => f.serveur.listen(port, '127.0.0.1', r));
  f.adresse = { ip: '127.0.0.1', port: f.serveur.address().port };
  return f;
};

await Promise.all([
  (async () => { const f = await fausse(); const r = await imprimerDirect(f.adresse, TICKET); juste('ticket confirmé', r.success && r.confirme, r); await new Promise((x) => setTimeout(x, 100)); juste('ticket reçu entier, une fois', f.recu.length === 1 && f.recu[0].equals(TICKET), f.recu.map((x) => x.length)); }),
  (async () => { const f = await fausse({ papier: true }); const r = await imprimerDirect(f.adresse, TICKET); juste('papier : rien envoyé', !r.success && r.code === 'papier' && r.rienEnvoye && !f.recu.length, r); f.mode = {}; const r2 = await imprimerDirect(f.adresse, TICKET); juste('papier remis', r2.success, r2); }),
  (async () => { const f = await fausse({ capot: true }); const r = await etatDirect(f.adresse); juste('capot ouvert', r.repond && r.code === 'capot', r); }),
  (async () => { const f = await fausse({ bientot: true }); const r = await imprimerDirect(f.adresse, TICKET); juste('papier bientôt fini', r.success && r.bientotFini, r); }),
  (async () => { const f = await fausse({ finEnCours: true }); const r = await imprimerDirect(f.adresse, TICKET); juste('papier fini en plein ticket', !r.success && r.code === 'papier' && !r.rienEnvoye, r); }),
  (async () => { const f = await fausse({ coupe: true }); const r = await imprimerDirect(f.adresse, TICKET); juste('câble débranché en plein ticket', !r.success && r.code === 'coupure', r); }),
  (async () => { const f = await fausse({ muette: true }); const r = await imprimerDirect(f.adresse, TICKET); juste('muette : Windows peut reprendre', !r.success && r.code === 'muette' && r.rienEnvoye, r); }),
  (async () => { const f = await fausse({ sansAccuse: true }); const r = await imprimerDirect(f.adresse, TICKET); juste('modèle sans accusé', r.success && !r.confirme, r); }),
  (async () => { const f = await fausse(); await new Promise((r) => f.serveur.close(r)); const r = await imprimerDirect(f.adresse, TICKET); juste('éteinte', !r.success && r.code === 'injoignable' && r.rienEnvoye, r); }),
  (async () => { const f = await fausse({ lente: 400 }); const autre = net.connect(f.adresse.port, '127.0.0.1'); await new Promise((r) => setTimeout(r, 100)); setTimeout(() => autre.destroy(), 2500); const r = await imprimerDirect(f.adresse, TICKET); juste('occupée par une autre caisse', r.success, r); }),
  (async () => { const f = await fausse({ lente: 100 }); const r = await Promise.all(Array.from({ length: 6 }, () => imprimerDirect(f.adresse, TICKET))); await new Promise((x) => setTimeout(x, 100)); juste('coup de feu : 6 tickets', r.every((x) => x.success) && f.recu.length === 6 && f.recu.every((x) => x.equals(TICKET)), r); }),
  (async () => { const f = await fausse(); const r = await envoyerDirect(f.adresse, Buffer.from([27, 112, 0, 25, 250])); await new Promise((x) => setTimeout(x, 100)); juste('tiroir', r.success && f.recu[0]?.length === 5, r); }),
  (async () => { const f = await fausse(); const l = await chercher({ port: f.adresse.port, bases: ['127.0.0'] }); await new Promise((x) => setTimeout(x, 100)); juste('recherche sans rien envoyer', l.some((x) => x.ip === '127.0.0.1') && !f.recu.length, l); }),
].map((p) => (typeof p === 'function' ? p() : p)));

juste('nom avec adresse', adresseDansNom('Imprimante réseau · 192.168.1.50')?.ip === '192.168.1.50', null);
juste('nom Windows ordinaire', adresseDansNom('POS-80 192.168.1.241') === null && adresseDansNom('EPSON TM-T20III') === null, null);
juste('adresse hors du magasin refusée', adresseDansNom('X · 8.8.8.8') === null, null);
console.log(ko ? `❌ Imprimante : ${ko} essai(s) faux sur ${n}` : `✅ Imprimante : ${n} essais justes`);
process.exit(ko ? 1 : 0);
