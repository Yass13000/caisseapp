// @ts-nocheck
// Liaison directe avec une imprimante ticket du réseau (port 9100), sans passer par Windows.
//
// Windows accepte un ticket même si l'imprimante est éteinte ou sans papier. Ici on lui parle : état demandé
// avant (papier, capot), ticket envoyé, puis confirmation que le ticket est bien passé.
// Aucune dépendance à Electron : essayé par scripts/verif-imprimante.mjs avec une fausse imprimante.
import net from 'net';
import os from 'os';

const CONNEXION_MS = 2500;
const PATIENCE_MS = 8000;       // imprimante occupée par une autre caisse : elle n'accepte qu'un ticket à la fois
const REPONSE_MS = 900;
const CONFIRMATION_MS = 15000;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export const ADRESSE_RE = /(\d{1,3}(?:\.\d{1,3}){3})(?::(\d+))?\s*$/;
export const adresseLocale = (ip) => {
  const n = String(ip).split('.').map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return false;
  return n[0] === 10 || n[0] === 127 || (n[0] === 192 && n[1] === 168) || (n[0] === 172 && n[1] >= 16 && n[1] <= 31) || (n[0] === 169 && n[1] === 254);
};
/** « Imprimante réseau · 192.168.1.50 » : l'adresse est dans le nom (même règle que l'APK) */
export const adresseDansNom = (nom) => {
  const m = / · /.test(String(nom || '')) ? String(nom).match(ADRESSE_RE) : null;
  return m && adresseLocale(m[1]) ? { ip: m[1], port: Number(m[2]) || 9100 } : null;
};

export const MESSAGES = {
  papier: 'Plus de papier',
  capot: 'Capot ouvert',
  massicot: 'Massicot bloqué',
  erreur: 'Imprimante en erreur',
  injoignable: 'Imprimante éteinte ou débranchée',
  muette: "L'imprimante ne répond pas",
  coupure: "Coupure pendant l'impression",
  sansConfirmation: "L'imprimante n'a pas confirmé le ticket",
};
const panne = (code) => ({ success: false, code, error: MESSAGES[code] || MESSAGES.erreur });

const connecter = (ip, port, delai) => new Promise((resolve) => {
  const s = net.connect({ host: ip, port });
  const fin = (v) => { clearTimeout(t); s.removeAllListeners('error'); s.on('error', () => {}); if (!v) s.destroy(); resolve(v ? s : null); };
  const t = setTimeout(() => fin(false), delai);
  s.once('connect', () => { s.setNoDelay(true); fin(true); });
  s.once('error', () => fin(false));
});

// Deux sortes de réponses : l'état immédiat (0xx1xx10) et l'accusé après impression (0xx0xxxx)
function ecouter(socket) {
  const l = { etats: [], accuse: false, ferme: false, erreur: false, attentes: [] };
  const reveil = () => { const w = l.attentes; l.attentes = []; w.forEach((f) => f()); };
  socket.on('data', (b) => {
    for (const o of b) {
      if ((o & 0x93) === 0x12) l.etats.push(o);
      else if ((o & 0x90) === 0) l.accuse = true;
    }
    reveil();
  });
  socket.on('error', () => { l.erreur = true; reveil(); });
  socket.on('close', () => { l.ferme = true; reveil(); });
  l.attendre = (ms) => new Promise((r) => { const t = setTimeout(r, ms); l.attentes.push(() => { clearTimeout(t); r(); }); });
  return l;
}

async function demander(socket, l, n) {
  if (l.ferme) return null;
  l.etats.length = 0;
  socket.write(Buffer.from([0x10, 0x04, n]));
  const limite = Date.now() + REPONSE_MS;
  while (!l.etats.length && !l.ferme && Date.now() < limite) await l.attendre(limite - Date.now());
  return l.etats.length ? l.etats.shift() : null;
}

/** null si l'imprimante ne sait pas répondre, sinon { code: '' | 'papier' | …, bientotFini } */
async function lireEtat(socket, l) {
  const cause = await demander(socket, l, 2);
  if (cause === null) return null;
  const papier = await demander(socket, l, 4);
  const erreurs = await demander(socket, l, 3);
  let code = '';
  if (cause & 0x04) code = 'capot';
  else if ((papier !== null && papier & 0x60) || cause & 0x20) code = 'papier';
  else if (erreurs !== null && erreurs & 0x08) code = 'massicot';
  else if ((erreurs !== null && erreurs & 0x20) || cause & 0x40) code = 'erreur';
  return { code, bientotFini: papier !== null && !!(papier & 0x0c) };
}

// Une imprimante sert un ticket à la fois
const files = new Map();
const aLaSuite = (cle, travail) => {
  const p = (files.get(cle) || Promise.resolve()).then(travail, travail);
  const garde = p.catch(() => {});
  files.set(cle, garde);
  garde.then(() => { if (files.get(cle) === garde) files.delete(cle); });
  return p;
};

/** Ouvre la liaison et lit l'état ; insiste si l'imprimante est occupée. */
async function ouvrir(ip, port, patience) {
  const limite = Date.now() + patience;
  let relie = false;
  for (;;) {
    const socket = await connecter(ip, port, CONNEXION_MS);
    if (socket) {
      relie = true;
      const l = ecouter(socket);
      const etat = await lireEtat(socket, l);
      if (etat) return { socket, l, etat };
      socket.destroy();
    }
    if (Date.now() + 300 >= limite) return { code: relie ? 'muette' : 'injoignable' };
    await pause(300);
  }
}

/** État seul : { repond, code, bientotFini } */
export const etatDirect = ({ ip, port = 9100 }, patience = 0) => aLaSuite(`${ip}:${port}`, async () => {
  const o = await ouvrir(ip, port, patience);
  if (!o.socket) return { repond: false, code: o.code };
  o.socket.end();
  setTimeout(() => o.socket.destroy(), 300);
  return { repond: true, ...o.etat };
});

/**
 * Imprime et attend la confirmation. `rienEnvoye` : l'appelant peut prendre un autre chemin sans risque de doublon.
 */
export const imprimerDirect = ({ ip, port = 9100 }, octets) => aLaSuite(`${ip}:${port}`, async () => {
  const o = await ouvrir(ip, port, PATIENCE_MS);
  if (!o.socket) return { ...panne(o.code), rienEnvoye: true };
  const { socket, l, etat } = o;
  try {
    if (etat.code) return { ...panne(etat.code), rienEnvoye: true };
    l.accuse = false;
    socket.write(octets);
    socket.write(Buffer.from([0x1d, 0x72, 0x01])); // répondu une fois tout ce qui précède imprimé
    const limite = Date.now() + CONFIRMATION_MS;
    let vivante = false;
    while (!l.accuse && Date.now() < limite) {
      if (l.ferme) return panne('coupure');
      await l.attendre(700);
      if (l.accuse || l.ferme) continue;
      const e = await lireEtat(socket, l);
      if (e) { vivante = true; if (e.code) return panne(e.code); }
      else vivante = false;
    }
    if (!l.accuse && !vivante) return panne('sansConfirmation');
    return { success: true, confirme: l.accuse, bientotFini: etat.bientotFini };
  } finally {
    socket.end();
    setTimeout(() => socket.destroy(), 500);
  }
});

/** Octets sans réponse attendue (tiroir) */
export const envoyerDirect = ({ ip, port = 9100 }, octets) => aLaSuite(`${ip}:${port}`, async () => {
  const limite = Date.now() + PATIENCE_MS;
  let s = null;
  while (!s && Date.now() < limite) { s = await connecter(ip, port, CONNEXION_MS); if (!s) await pause(300); }
  if (!s) return { ...panne('injoignable'), rienEnvoye: true };
  await new Promise((r) => s.write(octets, r));
  s.end();
  setTimeout(() => s.destroy(), 500);
  return { success: true };
});

/** Adresses du magasin qui écoutent sur le port 9100. Rien ne leur est envoyé : ce peut être une imprimante de bureau. */
export async function chercher({ port = 9100, bases } = {}) {
  const reseaux = bases || [...new Set(Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && adresseLocale(i.address))
    .map((i) => i.address.split('.').slice(0, 3).join('.')))];
  const adresses = reseaux.flatMap((r) => Array.from({ length: 254 }, (_, i) => `${r}.${i + 1}`));
  const trouvees = [];
  await Promise.all(Array.from({ length: 64 }, async () => {
    for (let ip = adresses.shift(); ip; ip = adresses.shift()) {
      const s = await connecter(ip, port, 600);
      if (s) { s.destroy(); trouvees.push(ip); }
    }
  }));
  const cle = (ip) => ip.split('.').reduce((a, n) => a * 256 + Number(n), 0);
  return trouvees.sort((a, b) => cle(a) - cle(b)).map((ip) => ({ ip, port }));
}
