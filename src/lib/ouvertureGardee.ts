// Dernière ouverture de caisse connue, gardée sur l'appareil : rallumée sans internet, la caisse sait qu'elle
// est ouverte et encaisse encore. Écrite seulement sur réponse de la base (ou ouverture / clôture faite ici).
// Sans risque : au retour d'internet, l'envoi des ventes revérifie l'ouverture (syncOfflineOrders).
import { magasinDeCaisse } from '@/lib/magasin';

const CLE = 'relais_session';
let ecrite: string | null = null;

// Dans la page d'abord : les programmes Windows déjà installés refusent les réglages qu'ils ne connaissent pas.
// Aussi dans le programme quand il l'accepte : sa copie locale de la page n'a pas la même mémoire.
const api = () => (window as any).electronAPI;
const lire = (): string => {
  try { return localStorage.getItem(CLE) ?? String(api()?.getSetting?.(CLE, '') || ''); } catch { return ''; }
};

/** Stand : l'ouverture d'un magasin ne sert jamais à la caisse de l'autre */
const proprietaire = (resto: string) => (magasinDeCaisse(resto) > 1 ? `${resto}#${magasinDeCaisse(resto)}` : resto);

export const garderSession = (resto: string | null, id: string | null) => {
  if (!resto) return;
  const v = id ? `${proprietaire(resto)}|${id}` : '';
  if (ecrite === null) ecrite = lire();
  if (v === ecrite) return;
  ecrite = v;
  try { localStorage.setItem(CLE, v); } catch { /* la copie est un plus */ }
  try { api()?.setSetting?.(CLE, v); } catch { /* idem */ }
};
export const sessionGardee = (resto: string | null): string | null => {
  const [r, id] = lire().split('|');
  return resto && r === proprietaire(resto) && id ? id : null;
};
