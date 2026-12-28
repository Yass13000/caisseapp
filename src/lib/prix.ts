/**
 * LE calcul des prix : ce fichier est le seul endroit où un prix se calcule.
 *
 * Il est identique, à l'octet près, dans la borne, la caisse, l'appli client (src/lib/prix.ts)
 * et son serveur (api/_lib/prix.ts). Une règle se change ici, puis se recopie dans les autres :
 * « npm run verif:prix » refuse un fichier modifié d'un seul côté.
 *
 * Il ne dépend de rien (ni écran, ni base de données). Les totaux sont comptés en centimes :
 * 5,10 € × 3 donne 15,30 €, jamais 15,299999.
 */

// ─── Lecture et arrondi ──────────────────────────────────────────────────────

/** Prix lu dans la base ou dans un panier (« 7,50 » accepté) ; null s'il n'y en a pas */
export const lirePrix = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const texte = v.replace(/[\s€]/g, '').replace(',', '.');
  if (texte === '') return null;
  const n = Number(texte);
  return Number.isFinite(n) ? n : null;
};

/** Premier prix lisible de la liste, sinon 0. Un prix à 0 € est un prix : il n'est pas sauté. */
export const premierPrix = (...valeurs: unknown[]): number => {
  for (const v of valeurs) {
    const n = lirePrix(v);
    if (n !== null) return n;
  }
  return 0;
};

export const enCentimes = (v: unknown): number => Math.round((lirePrix(v) ?? 0) * 100);

/** Montant au centime près */
export const arrondi = (v: unknown): number => enCentimes(v) / 100;

// ─── Menu ou produit seul ────────────────────────────────────────────────────

/** Écart entre le menu et le produit seul quand la catégorie n'en a pas */
export const ECART_PAR_DEFAUT = 2;

/** Écart enregistré sur la catégorie. Un 0 enregistré reste 0 : menu et seul au même prix. */
export const ecartMenuSeul = (valeur: unknown): number => {
  const n = lirePrix(valeur);
  return n !== null && n >= 0 ? n : ECART_PAR_DEFAUT;
};

/** Le prix de la carte est-il celui du produit seul (sinon : celui du menu) ? */
export const carteAuPrixSeul = (type: unknown): boolean =>
  ['solo', 'seul'].includes(String(type ?? '').trim().toLowerCase());

/**
 * Prix d'un produit selon la formule choisie.
 *   carte au prix du menu : menu = prix, seul = prix − écart
 *   carte au prix du seul : seul = prix, menu = prix + écart
 *   catégorie sans menu   : toujours le prix de la carte
 * Avec une taille, `prix` est le prix de la taille.
 */
export const prixFormule = (p: {
  prix: unknown;
  /** La catégorie propose le choix menu / seul */
  avecMenu: boolean;
  /** default_type de la catégorie */
  type: unknown;
  /** solo_discount_price de la catégorie */
  ecart: unknown;
  /** Le client prend le produit seul */
  seul: boolean;
}): number => {
  const prix = enCentimes(p.prix);
  if (!p.avecMenu) return prix / 100;
  const ecart = enCentimes(ecartMenuSeul(p.ecart));
  if (carteAuPrixSeul(p.type)) return (p.seul ? prix : prix + ecart) / 100;
  return (p.seul ? Math.max(0, prix - ecart) : prix) / 100;
};

/** Prix d'une taille ; sans prix propre, celui du produit */
export const prixTaille = (taille: any, produit?: any): number =>
  lirePrix(taille?.price) || lirePrix(taille?.price_supplement) || premierPrix(produit?.price);

/** Prix d'une taille pour ce produit : la formule déjà choisie (menu ou seul) s'applique aussi à la taille */
export const prixTailleChoisie = (taille: any, produit: any): number =>
  typeof produit?.isSolo === 'boolean'
    ? prixFormule({
        prix: prixTaille(taille, produit),
        avecMenu: produit.is_menu === true,
        type: produit.default_type,
        ecart: produit.solo_discount_price,
        seul: produit.isSolo,
      })
    : prixTaille(taille, produit);

// ─── Options ─────────────────────────────────────────────────────────────────

/** Prix d'un produit proposé comme option : celui réglé dans le groupe, sinon celui de sa fiche */
export const prixProduitEnOption = (reglage: any, produit: any): number =>
  lirePrix(reglage !== null && typeof reglage === 'object' ? reglage.price : reglage) ?? premierPrix(produit?.price);

/** Prix facturé d'une option choisie (choix offerts déjà déduits quand ils l'ont été) */
export const prixOption = (o: any): number =>
  o && typeof o === 'object'
    ? premierPrix(
        o.effective_price, o.price, o.unit_price,
        // Anciens paniers
        o.supplement, o.price_supplement, o.extra_price, o.extraPrice, o.price_diff, o.supplement_price, o.additional_price,
      )
    : 0;

export const quantiteOption = (o: any): number => {
  const q = Number(o?.qty ?? o?.quantity ?? o?.count ?? 1);
  return Number.isFinite(q) && q >= 1 ? q : 1;
};

/** Nombre de choix offerts d'une étape : le réglage du produit, sinon celui du groupe d'options */
export const choixOfferts = (reglageProduit: unknown, reglageGroupe: unknown): number =>
  Math.floor(Math.max(0, Number(reglageProduit) || 0) || Math.max(0, Number(reglageGroupe) || 0));

/** Prix facturés d'une étape, dans l'ordre reçu : les choix payants les moins chers sont offerts */
export const prixApresOfferts = (prix: unknown[], offerts: unknown): number[] => {
  const liste = prix.map(arrondi);
  liste
    .map((montant, rang) => ({ montant, rang }))
    .filter((x) => x.montant > 0)
    .sort((a, b) => a.montant - b.montant || a.rang - b.rang)
    .slice(0, choixOfferts(offerts, 0))
    .forEach((x) => { liste[x.rang] = 0; });
  return liste;
};

export const somme = (montants: unknown[]): number =>
  montants.reduce<number>((t, m) => t + enCentimes(m), 0) / 100;

/** Total d'une étape, choix offerts déduits */
export const totalEtape = (prix: unknown[], offerts: unknown): number => somme(prixApresOfferts(prix, offerts));

// ─── Lignes du panier ────────────────────────────────────────────────────────

const remplie = (v: any): boolean =>
  Array.isArray(v) ? v.length > 0 : Boolean(v) && typeof v === 'object' && Object.keys(v).length > 0;

/**
 * Options d'une ligne, à plat. Les mêmes choix sont souvent rangés sous plusieurs noms :
 * une seule liste est lue, sinon ils seraient comptés deux fois.
 */
export const optionsDeLaLigne = (ligne: any): any[] => {
  if (!ligne) return [];
  const listes = [
    ligne.selectedSubOptions, ligne.options, ligne.selectedOptions, ligne.variantSubOptions,
    ligne.flatOptions, ligne.selections, ligne.directSubOptions,
  ];
  const choisie = listes.find(remplie);
  const entrees = [
    ...(Array.isArray(choisie) ? choisie : choisie ? Object.values(choisie).flat() : []),
    ...(Array.isArray(ligne.comboSelections) ? ligne.comboSelections : []),
  ];
  return entrees.flatMap((e: any) => {
    if (!e || typeof e !== 'object') return [];
    if (Array.isArray(e.options)) return e.options.filter(Boolean);
    if (Array.isArray(e.items)) return e.items.filter(Boolean);
    const produit = e.selectedOption || e.selectedProduct || e.product;
    if (produit && typeof produit === 'object') {
      return [produit, ...(Array.isArray(produit.options) ? produit.options.filter(Boolean) : [])];
    }
    return [e];
  });
};

/** Somme des options d'une ligne, pour un article */
export const prixDesOptions = (ligne: any): number =>
  somme(optionsDeLaLigne(ligne).map((o) => arrondi(prixOption(o)) * quantiteOption(o)));

export const estRecompense = (ligne: any): boolean =>
  ligne?.isReward === true || ligne?.is_reward === true || ligne?.product?.isReward === true;

/** Prix de l'article sans ses options. Récompense fidélité : offert, ses suppléments restent dus. */
export const prixDeBase = (ligne: any): number =>
  !ligne || estRecompense(ligne)
    ? 0
    : arrondi(premierPrix(ligne.product?.base_price, ligne.product?.price, ligne.base_price, ligne.price));

/** Prix d'un article, options comprises */
export const prixUnitaire = (ligne: any): number => somme([prixDeBase(ligne), prixDesOptions(ligne)]);

export const quantiteLigne = (ligne: any): number => Number(ligne?.quantity) || 1;

export const totalLigne = (ligne: any): number => arrondi(prixUnitaire(ligne) * quantiteLigne(ligne));

export const totalPanier = (lignes: any[]): number => somme((lignes || []).map(totalLigne));

// ─── Ligne déjà vendue que l'on modifie ──────────────────────────────────────

/**
 * Prix d'une ligne modifiée : on part du prix VENDU, jamais de la carte du jour. Une réduction ou un
 * ancien prix reste donc acquis. Passer de menu à seul (ou l'inverse) n'ajoute que l'écart de la formule.
 */
export const prixFormuleModifiee = (p: Parameters<typeof prixFormule>[0] & { vendu: unknown; etaitSeul: boolean }): number =>
  Math.max(0, somme([p.vendu, prixFormule(p), -prixFormule({ ...p, seul: p.etaitSeul })]));

export type ChoixFacture = { cle: string; prix: unknown };

/**
 * Prix facturés d'une étape dont certains choix étaient déjà vendus.
 *   étape inchangée     : chaque choix garde le prix payé
 *   sans choix offert   : les choix gardés aussi, seuls les nouveaux sont au prix du jour
 *   avec choix offerts  : l'étape modifiée est recomptée (les moins chers sont offerts)
 */
export const prixEtapeModifiee = (choix: ChoixFacture[], offerts: unknown, vendus: ChoixFacture[] = []): number[] => {
  const reste = [...vendus];
  const gardes = choix.map((c) => {
    const i = reste.findIndex((v) => v.cle === c.cle);
    const [vendu] = i < 0 ? [] : reste.splice(i, 1);
    return vendu ? arrondi(vendu.prix) : null;
  });
  const inchangee = reste.length === 0 && gardes.every((g) => g !== null);
  if (inchangee || choixOfferts(offerts, 0) === 0) return choix.map((c, i) => gardes[i] ?? arrondi(c.prix));
  return prixApresOfferts(choix.map((c) => c.prix), offerts);
};

/**
 * Réduction portée par une commande enregistrée, en centimes : ce qui manque entre ses lignes et son total.
 * Le total annoncé au client fait foi, que la réduction ait été notée ou non.
 * null : total impossible à retrouver depuis les lignes, la commande ne doit pas être recalculée.
 */
export const reductionEnregistree = (p: { total: unknown; lignes: unknown; frais: unknown }): number | null => {
  if (lirePrix(p.total) === null) return 0;
  const lignes = enCentimes(p.lignes);
  const ecart = lignes + enCentimes(p.frais) - enCentimes(p.total);
  if (Math.abs(ecart) <= 2) return 0;
  return ecart > 0 && ecart <= lignes ? ecart : null;
};

// ─── Commandes déjà enregistrées ─────────────────────────────────────────────

/**
 * Prix sans options d'une ligne enregistrée. Chaque écran a eu son format :
 *   borne et appli : base_price sans options, price options comprises
 *   caisse         : base_price sans options ; avant, seulement product.price sans options
 * `options` : somme des options de la ligne, si l'écran l'a déjà.
 */
export const prixDeBaseEnregistre = (ligne: any, options: number = prixDesOptions(ligne)): number => {
  if (!ligne || estRecompense(ligne)) return 0;
  const base = lirePrix(ligne.base_price) ?? lirePrix(ligne.product?.base_price);
  if (base !== null) return arrondi(base);

  const prix = lirePrix(ligne.price);
  const unitaire = lirePrix(ligne.unit_price);
  const connu = prix ?? unitaire;
  if (connu === null) return arrondi(ligne.product?.price);
  if (options <= 0) return arrondi(connu);
  // price sans options à côté de unit_price options comprises
  if (prix !== null && unitaire !== null && enCentimes(unitaire) === enCentimes(prix) + enCentimes(options)) return arrondi(prix);
  return connu >= options ? somme([connu, -options]) : arrondi(connu);
};

/** Montant d'une ligne enregistrée : celui qui a été payé s'il est noté, sinon recalculé */
export const totalLigneEnregistree = (ligne: any, options: number = prixDesOptions(ligne)): number => {
  const paye = lirePrix(ligne?.total_price) ?? lirePrix(ligne?.totalPrice) ?? lirePrix(ligne?.total) ?? lirePrix(ligne?.item_total);
  return paye !== null ? arrondi(paye) : arrondi(somme([prixDeBaseEnregistre(ligne, options), options]) * quantiteLigne(ligne));
};

// ─── À partir du total ───────────────────────────────────────────────────────

/** Part hors taxe et TVA d'un montant taxe comprise : leur somme redonne toujours ce montant */
export const detailTva = (ttc: unknown, taux: unknown = 10) => {
  const lu = lirePrix(taux);
  const vatRate = lu !== null && lu >= 0 ? lu : 10;
  const total = arrondi(ttc);
  const ht = arrondi(total / (1 + vatRate / 100));
  return { ttc: total, ht, vat: somme([total, -ht]), vatRate };
};

/** Points gagnés : comptés sur les centimes, 6,50 € ne devient pas 6,4999 */
export const pointsGagnes = (montant: unknown, pointsParEuro: number): number =>
  Math.floor((enCentimes(montant) * pointsParEuro) / 100);
