// Dernière ouverture de caisse connue, gardée sur l'appareil : rallumée sans internet, la caisse sait qu'elle
// est ouverte et encaisse encore. Écrite seulement sur réponse de la base (ou ouverture / clôture faite ici).
// Sans risque : au retour d'internet, l'envoi des ventes revérifie l'ouverture (syncOfflineOrders).
const CLE = 'relais_session';
let ecrite: string | null = null;

// Dans la page d'abord : les programmes Windows déjà installés refusent les réglages qu'ils ne connaissent pas.
// Aussi dans le programme quand il l'accepte : sa copie locale de la page n'a pas la même mémoire.
const api = () => (window as any).electronAPI;
const lire = (): string => {
  try { return localStorage.getItem(CLE) ?? String(api()?.getSetting?.(CLE, '') || ''); } catch { return ''; }
};

export const garderSession = (resto: string | null, id: string | null) => {
  if (!resto) return;
  const v = id ? `${resto}|${id}` : '';
  if (ecrite === null) ecrite = lire();
  if (v === ecrite) return;
  ecrite = v;
  try { localStorage.setItem(CLE, v); } catch { /* la copie est un plus */ }
  try { api()?.setSetting?.(CLE, v); } catch { /* idem */ }
};
export const sessionGardee = (resto: string | null): string | null => {
  const [r, id] = lire().split('|');
  return resto && r === resto && id ? id : null;
};
