// Enregistrement d'une vente : refus définitif de la base, ou panne passagère ?

/**
 * Refus définitif : donnée refusée, droit manquant, colonne ou fonction absente. Renvoyer la même vente échouerait pareil.
 * Tout le reste (base surchargée, délai dépassé, jeton périmé, serveur en panne) est passager : la vente est
 * gardée sur la caisse et renvoyée plus tard, comme pendant une coupure.
 */
export const estRefusDefinitif = (e: any): boolean =>
  /^(22|23|42|44|P0)\w{3}$|^PGRST[12]\d\d$/.test(String(e?.code || ''));

export const DELAI_ENREGISTREMENT_MS = 8000;

/** Attend une réponse au plus « ms » : au-delà, c'est une coupure (la demande est abandonnée). ms = 0 : sans limite. */
export const avecDelai = async <T,>(demande: PromiseLike<T> & { abortSignal?: (s: AbortSignal) => PromiseLike<T> }, ms = DELAI_ENREGISTREMENT_MS): Promise<T> => {
  if (!ms) return await demande;
  const arret = new AbortController();
  let minuteur: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(typeof demande.abortSignal === 'function' ? demande.abortSignal(arret.signal) : demande),
      new Promise<never>((_, refuser) => {
        minuteur = setTimeout(() => { refuser(new Error('Délai réseau dépassé')); arret.abort(); }, ms);
      }),
    ]);
  } finally {
    clearTimeout(minuteur);
  }
};
