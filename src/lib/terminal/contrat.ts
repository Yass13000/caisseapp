// Contrat commun à tous les terminaux de paiement. FICHIER IDENTIQUE dans la borne et la caisse
// (contrôlé par npm run verif:terminal : le modifier ici, c'est le recopier là-bas).
//
// La borne et la caisse ne connaissent que ce contrat ; un connecteur le traduit pour chaque famille de terminaux.
// Règle d'argent : dans le doute, UNKNOWN. Jamais « refusé » sans preuve, jamais un second débit tout seul.

export interface Demande {
  /** Montant en centimes */
  centimes: number;
  /** Unique par tentative */
  reference: string;
  libelle?: string;
  /** Paiement déjà envoyé au terminal : reprendre son suivi, sans nouveau débit */
  reprise?: string;
  /** Le terminal a pris le paiement ; identifiant à garder pour le relire */
  onTx?: (tx: string) => void;
  onMessage?: (message: string) => void;
  onDetail?: (detail: string) => void;
  /** false : l'écran qui attendait n'existe plus, le connecteur arrête de suivre */
  vivant?: () => boolean;
}

export interface Resultat {
  success: boolean;
  /**
   * SUCCESS : débité. FAILED : refusé ou non présenté. CANCELLED : annulé.
   * HARDWARE_ERROR : le terminal n'a pas pris le paiement. TIMEOUT : délai dépassé, terminal impossible à annuler.
   * UNKNOWN : peut-être débité. Un connecteur peut rendre d'autres codes d'échec (lecteur non connecté…).
   */
  status: 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'HARDWARE_ERROR' | 'TIMEOUT' | 'UNKNOWN' | (string & {});
  message: string;
  detail?: string;
  txCode?: string | null;
  /** Montant confirmé par le terminal, quand il le donne : comparé au montant demandé */
  centimes?: number;
  /** Preuve qu'aucun débit n'a eu lieu */
  rienDebite?: boolean;
  /** Résultat inconnu, mais relisible plus tard */
  verifiable?: boolean;
  foreignTxId?: string;
}

/** Ce qu'est devenu un paiement déjà envoyé */
export interface Relecture {
  /** rien : aucun débit, prouvé. introuvable : pas de trace, sans preuve. inconnu : lecture impossible */
  etat: 'paye' | 'rien' | 'en_cours' | 'introuvable' | 'inconnu';
  code?: string | null;
  message?: string;
}

export interface Connecteur {
  /** Famille de terminaux : « sumup-solo », « sumup-bluetooth »… */
  famille: string;
  /** Terminal précis dans sa famille */
  id: string;
  nom: string;
  /** Au-delà, annulation demandée au terminal. Absent : le connecteur a ses propres délais */
  delaiMs?: number;
  /** Absent : toujours prêt. Sinon la carte n'est proposée qu'une fois la réponse « true » reçue */
  pret?(): Promise<boolean>;
  payer(demande: Demande): Promise<Resultat>;
  /** Demande l'annulation. true : prise en compte, l'issue arrive par payer() (le client a pu payer entre-temps) */
  annuler(): boolean;
  /** Présent : l'annulation ne se fait que sur le terminal. Phrase à montrer, annuler() ne fait rien */
  consigneAnnulation?: string;
  /** Absent : ce terminal ne sait pas dire après coup si un paiement est passé */
  relire?(paiement: { reference: string; tx?: string; debut: number }): Promise<Relecture>;
}

const occupes = new Set<string>();
const echec = (status: Resultat['status'], message: string): Resultat => ({ success: false, status, message });

/** Seul passage pour demander une carte, quel que soit le terminal */
export const encaisser = async (c: Connecteur, d: Demande, onDelai?: () => void): Promise<Resultat> => {
  if (!Number.isSafeInteger(d.centimes) || d.centimes <= 0) return echec('HARDWARE_ERROR', 'Montant invalide.');
  const cle = `${c.famille}:${c.id}`;
  if (occupes.has(cle)) return echec('HARDWARE_ERROR', 'Terminal occupé.');
  occupes.add(cle);
  let minuterie: ReturnType<typeof setTimeout> | undefined;
  try {
    const delai = new Promise<Resultat>((resolve) => {
      if (!c.delaiMs) return;
      minuterie = setTimeout(() => {
        if (c.annuler()) onDelai?.();
        else resolve(echec('TIMEOUT', 'Délai dépassé sur le terminal bancaire.'));
      }, c.delaiMs);
    });
    const r = await Promise.race([c.payer(d), delai]);
    if (r.success && r.centimes !== undefined && r.centimes !== d.centimes) {
      return echec('UNKNOWN', 'Le terminal a confirmé un autre montant.');
    }
    // Un succès s'écrit d'une seule façon : les deux champs doivent le dire
    if (r.success !== (r.status === 'SUCCESS')) return echec('UNKNOWN', 'Réponse du terminal illisible.');
    return r;
  } catch (err) {
    // Panne en cours de route : le débit a pu partir
    return echec('UNKNOWN', (err as Error)?.message || 'Résultat du paiement inconnu.');
  } finally {
    clearTimeout(minuterie);
    occupes.delete(cle);
  }
};
