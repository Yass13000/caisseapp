// Connecteur des terminaux qui parlent la langue commune française (« Caisse-AP », ancien « Concert » version 3) par le réseau :
// Ingenico, Verifone, PAX, et terminaux Nepting réglés sur Concert. FICHIER IDENTIQUE dans la borne et la caisse.
//
// Écrit d'après ce qui est public, sans la documentation officielle : À CONFIRMER SUR UN VRAI TERMINAL.
// D'où la prudence : seul un « accepté » net vaut paiement, seul un « non abouti » net vaut refus, le reste est « à vérifier ».
import type { Connecteur, Demande, Resultat } from './contrat';
import { tuyau } from './tuyau';

export interface TerminalReseau { hote: string; port: number; nom: string }

const CLE = 'tpe_reseau';
export const PORT_HABITUEL = 8888;

/** Numéro d'éditeur donné par l'Association du Paiement. Vide : pas encore le nôtre, le champ n'est pas envoyé */
const NUMERO_EDITEUR = '';

const CONNEXION_MS = 5000;
const LECTURE_MS = 2000;
const SILENCE_MS = 5 * 60_000;  // au-delà : résultat inconnu. Une carte peut prendre plus de 90 s
const FIN_MESSAGE_MS = 250;     // message complet : un dernier instant pour les champs encore en route

const nombre = (t: string) => t.split('.').map(Number);
/** Adresse du réseau du magasin, jamais une adresse d'internet */
export const adresseLocale = (hote: string): boolean => {
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(hote)) return false;
  const [a, b, c, d] = nombre(hote);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
};

export const terminalReseau = (): TerminalReseau | null => {
  try {
    const t = JSON.parse(localStorage.getItem(CLE) || 'null');
    return t && adresseLocale(t.hote) && t.port > 0 ? { hote: t.hote, port: Number(t.port), nom: t.nom || 'TPE' } : null;
  } catch { return null; }
};
export const choisirTerminalReseau = (t: TerminalReseau | null) => {
  if (t) localStorage.setItem(CLE, JSON.stringify(t)); else localStorage.removeItem(CLE);
};

/** Un message : 2 lettres, longueur sur 3 chiffres, valeur, et ainsi de suite */
export const ecrire = (champs: [string, string][]) =>
  champs.map(([nom, v]) => nom + String(v.length).padStart(3, '0') + v).join('');

/** null : message incomplet ou illisible */
export const lireChamps = (texte: string): Record<string, string> | null => {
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

export const demandeDebit = (centimes: number) => ecrire([
  ['CZ', '0300'],
  ...(NUMERO_EDITEUR ? [['CJ', NUMERO_EDITEUR] as [string, string]] : []),
  ['CA', '01'],
  ['CB', String(centimes).padStart(2, '0')],
  ['CD', '0'],    // débit
  ['CE', '978'],  // euro
]);

const doute = (message: string): Resultat =>
  ({ success: false, status: 'UNKNOWN', message, detail: 'Regardez le ticket du TPE avant de continuer.' });
const pasParti = (message: string, detail?: string): Resultat => ({ success: false, status: 'HARDWARE_ERROR', message, detail });

const verdict = (r: Record<string, string>): Resultat => {
  const centimes = /^\d+$/.test(r.CB || '') ? Number(r.CB) : undefined;
  if (r.AE === '10') return { success: true, status: 'SUCCESS', message: 'Paiement accepté', txCode: r.AC?.trim() || null, centimes };
  if (r.AE === '01') {
    return { success: false, status: 'FAILED', message: 'Paiement non abouti', detail: `Refusé ou annulé sur le TPE${r.AF ? ` (code ${r.AF})` : ''}.`, rienDebite: true };
  }
  return doute('Réponse du TPE illisible');
};

/** Le terminal répond-il ? Aucun montant envoyé */
export const verifierLiaison = async (hote: string, port: number): Promise<{ ok: boolean; message: string }> => {
  const t = tuyau();
  if (!t) return { ok: false, message: 'Application à mettre à jour' };
  if (!adresseLocale(hote)) return { ok: false, message: 'Adresse invalide' };
  const id = `liaison-${Date.now()}`;
  const r = await t.ouvrir({ id, hote, port, donnees: '', delaiMs: CONNEXION_MS }).catch(() => ({ envoye: false, erreur: undefined }));
  await t.fermer({ id }).catch(() => {});
  return r.envoye ? { ok: true, message: 'Le TPE répond' } : { ok: false, message: r.erreur || 'TPE introuvable' };
};

export const caisseAp = ({ hote, port, nom }: TerminalReseau): Connecteur => ({
  famille: 'caisse-ap', id: `${hote}:${port}`, nom,
  pret: async () => Boolean(tuyau()),
  consigneAnnulation: 'Annulez sur le terminal, avec la touche rouge',
  annuler: () => false,
  payer: async (d: Demande): Promise<Resultat> => {
    const t = tuyau();
    if (!t) return pasParti('Application à mettre à jour');
    const id = d.reprise || d.reference;
    if (!d.reprise) {
      let depart;
      try {
        depart = await t.ouvrir({ id, hote, port, donnees: demandeDebit(d.centimes), delaiMs: CONNEXION_MS });
      } catch {
        return doute('Envoi non confirmé'); // la demande a pu partir
      }
      if (!depart.envoye) return pasParti(depart.erreur || 'TPE éteint ou introuvable', 'Vérifiez qu\'il est allumé et relié au réseau.');
    }
    d.onTx?.(id);
    try {
      const debut = Date.now();
      let recu = '';
      while (Date.now() - debut < SILENCE_MS) {
        const complet = Boolean(lireChamps(recu)?.AE);
        const l = await t.lire({ id, depuis: recu.length, attenteMs: complet ? FIN_MESSAGE_MS : LECTURE_MS });
        recu += l.donnees;
        const champs = lireChamps(recu);
        // Complet, et plus rien n'arrive : on conclut. Un message coupé en route n'est jamais lu comme un résultat
        if (champs?.AE && (l.ferme || (complet && !l.donnees))) return verdict(champs);
        if (l.ferme) return doute(recu ? 'Réponse du TPE illisible' : 'Réponse du TPE perdue');
      }
      return doute('Pas de réponse du TPE');
    } catch {
      return doute('Réponse du TPE perdue');
    } finally {
      t.fermer({ id }).catch(() => {});
    }
  },
});
