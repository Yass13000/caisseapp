// Passage vers un terminal de paiement du réseau du magasin, demandé par la page. FICHIER IDENTIQUE dans la borne et la caisse.
// Il transporte du texte sans le comprendre et garde la réponse, pour ne pas la perdre si la page se recharge.
const net = require('net');

const VIE_MS = 6 * 60_000;       // un lien oublié par la page finit par se fermer
const GARDE_MS = 30 * 60_000;    // réponse gardée après la fermeture
const MAX = 64 * 1024;

const liens = new Map(); // id → { cible, socket, recu, ferme, attentes }

const adresseLocale = (hote) => {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(String(hote))) return false;
  const [a, b, c, d] = String(hote).split('.').map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
};

const reveiller = (l) => { const w = l.attentes; l.attentes = []; w.forEach((f) => f()); };

function ouvrir({ id, hote, port, donnees = '', delaiMs = 5000 } = {}) {
  if (!id || !adresseLocale(hote) || !Number.isInteger(port) || port < 1 || port > 65535
    || typeof donnees !== 'string' || donnees.length > 4096) return Promise.resolve({ envoye: false, erreur: 'Adresse invalide' });
  if (liens.has(id)) return Promise.resolve({ envoye: true }); // même demande répétée : jamais envoyée deux fois
  const cible = `${hote}:${port}`;
  for (const l of liens.values()) if (l.cible === cible && !l.ferme) return Promise.resolve({ envoye: false, erreur: 'TPE occupé' });

  return new Promise((resolve) => {
    const socket = net.connect({ host: hote, port });
    const l = { cible, socket, recu: '', ferme: false, attentes: [] };
    liens.set(id, l);
    let relie = false;
    const abandon = setTimeout(() => socket.destroy(), Math.min(Math.max(delaiMs, 500), 15_000));
    let vie;
    socket.on('connect', () => {
      relie = true;
      clearTimeout(abandon);
      vie = setTimeout(() => socket.destroy(), VIE_MS);
      socket.setKeepAlive(true, 10_000);
      socket.setNoDelay(true);
      if (donnees) socket.write(donnees, 'latin1');
      resolve({ envoye: true });
    });
    socket.on('data', (b) => {
      l.recu += b.toString('latin1');
      if (l.recu.length > MAX) socket.destroy();
      reveiller(l);
    });
    socket.on('error', () => {}); // suivi de « close »
    socket.on('close', () => {
      clearTimeout(abandon);
      clearTimeout(vie);
      l.ferme = true;
      if (!relie) { liens.delete(id); resolve({ envoye: false, erreur: 'TPE éteint ou introuvable' }); }
      else setTimeout(() => liens.delete(id), GARDE_MS).unref?.();
      reveiller(l);
    });
  });
}

async function lire({ id, depuis = 0, attenteMs = 0 } = {}) {
  const l = liens.get(id);
  if (!l) return { donnees: '', ferme: true };
  if (l.recu.length <= depuis && !l.ferme) {
    await new Promise((resolve) => {
      const t = setTimeout(resolve, Math.min(Math.max(attenteMs, 0), 20_000));
      l.attentes.push(() => { clearTimeout(t); resolve(); });
    });
  }
  return { donnees: l.recu.slice(depuis), ferme: l.ferme };
}

async function fermer({ id } = {}) {
  const l = liens.get(id);
  if (!l) return;
  l.socket.destroy();
  l.ferme = true; // tout de suite : le paiement suivant ne doit pas croire le terminal occupé
  reveiller(l);
}

/** Un terminal attend peut-être une carte : ne pas recharger la page */
const occupe = () => [...liens.values()].some((l) => !l.ferme);

module.exports = { ouvrir, lire, fermer, occupe };
