// Faux terminal de paiement sur le réseau, pour les essais. FICHIER IDENTIQUE dans la borne et la caisse.
// Il répond comme un terminal « Caisse-AP » d'après ce qui est public (champs : 2 lettres, longueur sur 3 chiffres, valeur).
// À recaler sur la documentation officielle avant d'écrire le vrai connecteur.
//
// À la main :  tsx scripts/terminal/faux-terminal.mts [cas] [port]     (cas : voir CAS, port 8888 par défaut)
import net from 'node:net';
import { fileURLToPath } from 'node:url';

export const CAS = {
  paye: 'accepte la carte',
  refuse: 'refuse la carte',
  annule: 'le client appuie sur la croix rouge',
  lent: 'accepte après un long moment',
  coupe: 'débite, puis le réseau tombe avant la réponse',
  muet: 'ne répond jamais',
  montant: 'confirme un autre montant',
  illisible: 'répond n’importe quoi',
  morceaux: 'accepte, mais la réponse arrive en plusieurs bouts',
} as const;
export type Cas = keyof typeof CAS;

export const coder = (champs: Record<string, string>) =>
  Object.entries(champs).map(([k, v]) => k + String(v.length).padStart(3, '0') + v).join('');

/** null : message incomplet ou illisible */
export const decoder = (texte: string): Record<string, string> | null => {
  const champs: Record<string, string> = {};
  for (let i = 0; i < texte.length;) {
    const tete = /^([A-Z]{2})(\d{3})/.exec(texte.slice(i, i + 5));
    if (!tete) return null;
    const fin = i + 5 + Number(tete[2]);
    if (fin > texte.length) return null;
    champs[tete[1]] = texte.slice(i + 5, fin);
    i = fin;
  }
  return Object.keys(champs).length ? champs : null;
};

export interface FauxTerminal {
  port: number;
  cas: Cas;
  lenteurMs: number;
  /** Ce que la banque a vraiment débité, en centimes : c'est la vérité à laquelle comparer la caisse */
  debits: number[];
  /** Combien de fois la carte a été demandée */
  demandes: number;
  fermer(): Promise<void>;
}

export const ouvrirFauxTerminal = (cas: Cas = 'paye', port = 0): Promise<FauxTerminal> => new Promise((resolve, reject) => {
  const liens = new Set<net.Socket>();
  let occupe = false;
  const t: FauxTerminal = {
    port, cas, lenteurMs: 300, debits: [], demandes: 0,
    fermer: () => new Promise((fin) => { liens.forEach((l) => l.destroy()); serveur.close(() => fin()); }),
  };
  const serveur = net.createServer((lien) => {
    liens.add(lien);
    lien.on('close', () => liens.delete(lien)).on('error', () => {});
    let recu = '';
    lien.on('data', async (bout) => {
      recu += bout.toString('ascii');
      const d = decoder(recu);
      if (!d) return;
      recu = '';
      const commun = { CZ: d.CZ || '0300', CJ: d.CJ || '', CA: d.CA || '01', CB: d.CB || '', CD: d.CD || '0', CE: d.CE || '978' };
      const non = (raison: string) => lien.write(coder({ ...commun, AE: '01', AF: raison }));
      if (occupe) return void non('04');
      occupe = true;
      t.demandes++;
      const centimes = Number(d.CB);
      const oui = coder({ ...commun, AE: '10', AC: '012345' });
      const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms));
      await attendre(20);
      if (t.cas === 'muet') return; // reste occupé, comme un terminal planté
      switch (t.cas) {
        case 'refuse': non('01'); break;
        case 'annule': non('02'); break;
        case 'lent': await attendre(t.lenteurMs); t.debits.push(centimes); lien.write(oui); break;
        case 'coupe': t.debits.push(centimes); lien.destroy(); break;
        case 'montant': t.debits.push(centimes + 100); lien.write(coder({ ...commun, CB: String(centimes + 100), AE: '10' })); break;
        case 'illisible': lien.write('????'); lien.end(); break;
        case 'morceaux': {
          t.debits.push(centimes);
          for (const c of [oui.slice(0, 7), oui.slice(7, 30), oui.slice(30)]) { lien.write(c); await attendre(15); }
          break;
        }
        default: t.debits.push(centimes); lien.write(oui);
      }
      occupe = false;
    });
  });
  serveur.on('error', reject);
  serveur.listen(port, port ? '0.0.0.0' : '127.0.0.1', () => { t.port = (serveur.address() as net.AddressInfo).port; resolve(t); });
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cas = (process.argv[2] || 'paye') as Cas;
  if (!(cas in CAS)) { console.log('Cas possibles :\n' + Object.entries(CAS).map(([k, v]) => `  ${k.padEnd(10)} ${v}`).join('\n')); process.exit(1); }
  const t = await ouvrirFauxTerminal(cas, Number(process.argv[3]) || 8888);
  t.lenteurMs = 20_000;
  console.log(`Faux terminal prêt, port ${t.port} : ${CAS[cas]}`);
}
