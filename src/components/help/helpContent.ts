// Tutos de la caisse : une capture d'écran par étape, la zone à toucher entourée, un texte très court.
// Les zones sont en pixels sur les captures (1280 × 800), images dans public/aide/.

/** Zone entourée sur la capture : x, y, largeur, hauteur (pixels sur 1280 × 800) */
export type HelpZone = [number, number, number, number];

export interface HelpStep {
  img: string;
  text: string;
  zone?: HelpZone;
}

export interface HelpGuide {
  id: string;
  title: string;
  steps: HelpStep[];
}

export interface HelpSection {
  id: HelpSectionId;
  title: string;
  guides: HelpGuide[];
}

export type HelpSectionId =
  | 'demarrer' | 'commande' | 'encaisser' | 'livraison' | 'suivi' | 'en-cours' | 'historique' | 'journee' | 'stocks';

export const HELP_IMAGE_SIZE = { w: 1280, h: 800 };

export const HELP_SECTIONS: HelpSection[] = [
  {
    id: 'demarrer',
    title: 'Bien démarrer',
    guides: [
      {
        id: 'deverrouiller',
        title: 'Ouvrir la caisse',
        steps: [
          { img: 'verrou', zone: [528, 318, 224, 300], text: 'Tapez votre code à 4 chiffres. Le responsable vous donne ce code.' },
          { img: 'ouvrir-journee', zone: [566, 350, 148, 64], text: 'Le matin, comptez l\'argent du tiroir. Tapez le montant ici.' },
          { img: 'ouvrir-journee', zone: [428, 524, 424, 56], text: 'Appuyez sur « Ouvrir la caisse ». C\'est prêt.' },
        ],
      },
      {
        id: 'boutons',
        title: 'Les boutons à droite',
        steps: [
          { img: 'accueil', zone: [1221, 51, 44, 42], text: 'Commandes en cours : toutes les commandes en préparation.' },
          { img: 'accueil', zone: [1221, 112, 44, 42], text: 'Suivi : les commandes pas encore payées. Le chiffre rouge dit combien.' },
          { img: 'accueil', zone: [1221, 175, 44, 42], text: 'Historique : toutes les ventes du jour.' },
          { img: 'accueil', zone: [1221, 237, 44, 42], text: 'Tiroir : ouvre le tiroir-caisse.' },
          { img: 'accueil', zone: [1221, 299, 44, 42], text: 'Caisse : ticket X et fermeture du soir.' },
          { img: 'accueil', zone: [1221, 360, 44, 42], text: 'Stocks : mettre un produit en rupture.' },
          { img: 'accueil', zone: [1221, 422, 44, 42], text: 'Réglages : réservé au responsable.' },
          { img: 'accueil', zone: [1215, 666, 56, 56], text: 'Bouton bleu : le client paie tout par carte, en un seul geste.' },
          { img: 'accueil', zone: [1221, 484, 44, 42], text: 'Point d\'interrogation : cette aide. Il y en a aussi un dans chaque fenêtre.' },
          { img: 'accueil', zone: [1221, 736, 44, 42], text: 'Cadenas : verrouille la caisse quand vous partez.' },
        ],
      },
    ],
  },
  {
    id: 'commande',
    title: 'Prendre une commande',
    guides: [
      {
        id: 'commande-simple',
        title: 'Faire une commande',
        steps: [
          { img: 'accueil', zone: [8, 40, 672, 44], text: 'D\'abord, choisissez : sur place, à emporter ou livraison.' },
          { img: 'categorie', zone: [386, 105, 175, 48], text: 'Touchez une catégorie.' },
          { img: 'categorie', zone: [21, 245, 289, 108], text: 'Touchez le produit que le client veut.' },
          { img: 'options', zone: [778, 33, 163, 52], text: 'Seul ou en menu ? Touchez le bon choix.' },
          { img: 'sauce', zone: [955, 223, 283, 95], text: 'Touchez la sauce. Pas de sauce : « Non merci ».' },
          { img: 'sauce', zone: [456, 119, 432, 60], text: 'Les cases jaunes sont obligatoires. Il faut les remplir.' },
          { img: 'sauce', zone: [1097, 33, 151, 52], text: 'Appuyez sur « Suivant » pour passer à l\'étape d\'après.' },
          { img: 'accompagnement', zone: [43, 223, 283, 95], text: 'Choisissez l\'accompagnement.' },
          { img: 'boisson', zone: [1116, 33, 132, 52], text: 'Choisissez la boisson, puis appuyez sur « Valider ».' },
          { img: 'panier', zone: [955, 90, 243, 248], text: 'Le produit arrive à droite, dans la commande.' },
        ],
      },
      {
        id: 'panier',
        title: 'Changer la commande',
        steps: [
          { img: 'panier', zone: [1112, 162, 80, 24], text: 'Touchez + ou − pour changer la quantité.' },
          { img: 'panier', zone: [964, 162, 22, 22], text: 'La poubelle enlève un produit.' },
          { img: 'panier', zone: [956, 42, 168, 30], text: 'Touchez ici pour écrire le prénom du client.' },
          { img: 'panier', zone: [963, 598, 227, 78], text: 'Ici, une note pour la cuisine. Par exemple « Sans oignon ».' },
          { img: 'panier', zone: [1126, 732, 64, 52], text: 'La grande poubelle rouge efface toute la commande.' },
          { img: 'vider', zone: [648, 484, 182, 56], text: 'Touchez « Oui, annuler ». Vous vous êtes trompé ? « Retour ».' },
        ],
      },
    ],
  },
  {
    id: 'encaisser',
    title: 'Encaisser',
    guides: [
      {
        id: 'carte',
        title: 'Paiement par carte',
        steps: [
          { img: 'panier', zone: [1035, 732, 83, 52], text: 'Appuyez sur « Payer ».' },
          { img: 'payer', zone: [520, 600, 192, 80], text: 'Touchez « Carte ». Le client paie sur le terminal. C\'est fini.' },
          { img: 'accueil', zone: [1215, 666, 56, 56], text: 'Plus rapide : le bouton bleu à droite. Tout part en carte d\'un coup.' },
        ],
      },
      {
        id: 'especes',
        title: 'Paiement en espèces',
        steps: [
          { img: 'payer', zone: [160, 184, 320, 72], text: 'En orange : ce que le client doit payer.' },
          { img: 'billet', zone: [521, 443, 155, 68], text: 'Le client donne un billet de 20 € ? Touchez « + 20 ».' },
          { img: 'billet', zone: [724, 600, 192, 80], text: 'Touchez « Espèces ».' },
          { img: 'rendu', zone: [160, 540, 320, 60], text: 'En orange : la monnaie à rendre au client.' },
          { img: 'rendu', zone: [160, 616, 320, 64], text: 'Rendez la monnaie, puis appuyez sur le bouton avec la coche.' },
          { img: 'payer', zone: [521, 213, 155, 68], text: 'Le client donne le compte exact ? Touchez « = » puis « Espèces ».' },
        ],
      },
      {
        id: 'deux-fois',
        title: 'Payer en deux fois',
        steps: [
          { img: 'deux-fois', zone: [688, 212, 432, 376], text: 'Tapez la première somme. Par exemple 5.' },
          { img: 'deux-fois', zone: [520, 600, 192, 80], text: 'Touchez le moyen de paiement : carte, espèces ou titre resto.' },
          { img: 'deux-fois', zone: [160, 184, 320, 72], text: 'Il reste ce montant à payer.' },
          { img: 'deux-fois', zone: [520, 600, 600, 80], text: 'Touchez le deuxième moyen de paiement pour finir.' },
          { img: 'deux-fois', zone: [434, 284, 28, 28], text: 'Une erreur ? La croix efface la ligne.' },
        ],
      },
      {
        id: 'titre-resto',
        title: 'Titre-restaurant',
        steps: [
          { img: 'payer', zone: [928, 600, 192, 80], text: 'Ticket ou carte resto : touchez « Titre resto ».' },
          { img: 'deux-fois', zone: [688, 212, 432, 376], text: 'Le titre ne paie pas tout ? Tapez son montant d\'abord, puis « Titre resto ». Le reste se paie après.' },
        ],
      },
      {
        id: 'remise',
        title: 'Faire une remise',
        steps: [
          { img: 'payer', zone: [222, 124, 36, 40], text: 'Dans « Payer », touchez les trois points.' },
          { img: 'remise', zone: [164, 188, 952, 64], text: 'Repas d\'un employé ou promotion ? Touchez le bon bouton.' },
          { img: 'remise-employe', zone: [164, 268, 952, 56], text: 'Pour un employé, écrivez son prénom.' },
          { img: 'remise-employe', zone: [164, 340, 952, 48], text: 'Choisissez la remise. Ou tapez un montant en euros.' },
          { img: 'remise-employe', zone: [164, 612, 952, 64], text: 'Appuyez sur « Valider », puis encaissez le reste.' },
        ],
      },
      {
        id: 'attente',
        title: 'Le client paie plus tard',
        steps: [
          { img: 'panier', zone: [963, 732, 64, 52], text: 'Le sablier envoie la commande en cuisine sans paiement.' },
          { img: 'suivi', zone: [66, 369, 1148, 80], text: 'Elle attend dans « Suivi ». Vous l\'encaissez quand le client paie.' },
        ],
      },
    ],
  },
  {
    id: 'livraison',
    title: 'Livraison',
    guides: [
      {
        id: 'livraison-client',
        title: 'Prendre une livraison',
        steps: [
          { img: 'accueil', zone: [461, 40, 219, 44], text: 'Touchez « Livraison ».' },
          { img: 'livraison-numero', zone: [76, 160, 493, 60], text: 'Tapez le numéro de téléphone du client.' },
          { img: 'livraison-client-connu', zone: [594, 180, 606, 68], text: 'Le client est déjà venu ? Il apparaît à droite. Touchez son nom.' },
          { img: 'livraison-numero', zone: [734, 200, 325, 40], text: 'Personne ? C\'est un nouveau client. Appuyez sur le bouton vert.' },
          { img: 'livraison-adresse', zone: [598, 262, 554, 40], text: 'Écrivez le numéro et la rue.' },
          { img: 'livraison-adresse', zone: [670, 305, 482, 48], text: 'Touchez la bonne adresse dans la liste.' },
          { img: 'livraison-fiche', zone: [598, 314, 602, 32], text: 'En vert : l\'adresse est bonne.' },
          { img: 'livraison-fiche', zone: [598, 385, 602, 38], text: 'Ajoutez l\'étage, le code ou l\'interphone.' },
          { img: 'livraison-fiche', zone: [669, 709, 78, 30], text: 'Tapez les frais de livraison.' },
          { img: 'livraison-fiche', zone: [994, 704, 206, 40], text: 'Appuyez sur « Valider commande ». Ajoutez ensuite les produits.' },
        ],
      },
      {
        id: 'livraison-payer',
        title: 'Envoyer la livraison',
        steps: [
          { img: 'livraison-panier', zone: [1035, 732, 83, 52], text: 'La commande est prête ? Appuyez sur « Payer ».' },
          { img: 'livraison-payer', zone: [384, 273, 512, 84], text: 'Le client paie au livreur : choisissez CB ou espèces.' },
          { img: 'livraison-payer', zone: [384, 397, 408, 48], text: 'En espèces : touchez le billet que le client va donner. Le livreur prépare la monnaie.' },
          { img: 'livraison-payer', zone: [566, 579, 330, 56], text: 'Appuyez sur « Envoyer la livraison ».' },
          { img: 'livraison-payer', zone: [384, 579, 170, 56], text: 'Le client paie tout de suite, à la caisse ? Touchez « Payé maintenant ».' },
        ],
      },
      {
        id: 'livreur-retour',
        title: 'Le livreur revient',
        steps: [
          { img: 'suivi-livraisons', zone: [470, 60, 170, 40], text: 'Ouvrez « Suivi », puis « Livraisons ».' },
          { img: 'suivi-livraisons', zone: [302, 280, 352, 26], text: 'Ici : comment le client paie et la monnaie à préparer.' },
          { img: 'suivi-livraisons', zone: [1070, 238, 128, 40], text: 'Le livreur rend l\'argent ? Touchez « Payée espèces » ou « Payée CB ».' },
        ],
      },
    ],
  },
  {
    id: 'suivi',
    title: 'Commandes à encaisser',
    guides: [
      {
        id: 'suivi-encaisser',
        title: 'Encaisser une commande borne ou app',
        steps: [
          { img: 'accueil', zone: [1221, 112, 44, 42], text: 'Touchez ce bouton. Un chiffre rouge = des commandes à payer.' },
          { img: 'suivi', zone: [66, 209, 1148, 80], text: 'Chaque ligne est une commande. Regardez le numéro et le nom.' },
          { img: 'suivi', zone: [1039, 229, 159, 40], text: 'Le client paie ? Touchez « Espèces » ou « CB ».' },
          { img: 'suivi-detail', zone: [907, 229, 41, 40], text: 'La flèche montre ce qu\'il y a dans la commande.' },
          { img: 'suivi', zone: [427, 333, 85, 16], text: '« Tickets sortis » : les tickets sont déjà imprimés.' },
        ],
      },
      {
        id: 'suivi-ouvrir',
        title: 'Changer une commande en attente',
        steps: [
          { img: 'suivi', zone: [956, 389, 75, 40], text: 'Touchez « Ouvrir ».' },
          { img: 'reprise', zone: [955, 90, 243, 212], text: 'La commande revient dans la caisse. Ajoutez ou enlevez des produits.' },
          { img: 'reprise', zone: [1035, 732, 83, 52], text: 'Appuyez sur « Payer » pour encaisser.' },
        ],
      },
      {
        id: 'suivi-supprimer',
        title: 'Le client est parti',
        steps: [
          { img: 'suivi', zone: [860, 229, 40, 40], text: 'La poubelle annule une commande pas payée.' },
          { img: 'suivi', zone: [677, 57, 221, 46], text: 'Les flèches changent de jour.' },
        ],
      },
    ],
  },
  {
    id: 'en-cours',
    title: 'Commandes en cours',
    guides: [
      {
        id: 'en-cours',
        title: 'Commandes en cours',
        steps: [
          { img: 'accueil', zone: [1221, 51, 44, 42], text: 'Touchez ce bouton pour voir toutes les commandes en préparation.' },
          { img: 'tableau', zone: [8, 72, 310, 194], text: 'Une carte = une commande. Le numéro est en haut.' },
          { img: 'tableau', zone: [328, 272, 307, 48], text: 'La commande est prête ? Touchez « Prêt ».' },
          { img: 'tableau', zone: [1175, 14, 89, 36], text: '« Fermer » pour revenir à la caisse.' },
        ],
      },
    ],
  },
  {
    id: 'historique',
    title: 'Ventes du jour',
    guides: [
      {
        id: 'historique-voir',
        title: 'Retrouver une vente',
        steps: [
          { img: 'accueil', zone: [1221, 175, 44, 42], text: 'Touchez ce bouton.' },
          { img: 'historique', zone: [956, 31, 256, 36], text: 'Cherchez avec le numéro ou le prénom.' },
          { img: 'historique', zone: [249, 25, 653, 48], text: 'Ces boutons trient : sur place, emporter, livraison, borne, app, caisse.' },
          { img: 'historique', zone: [1124, 100, 82, 520], text: 'Imprimante : refaire le ticket client. Toque : refaire le ticket cuisine.' },
        ],
      },
      {
        id: 'historique-modifier',
        title: 'Corriger une vente payée',
        steps: [
          { img: 'historique-detail', zone: [1215, 420, 32, 32], text: 'Touchez la flèche de la vente.' },
          { img: 'historique-detail', zone: [1054, 607, 92, 44], text: 'Appuyez sur « Modifier ».' },
          { img: 'correction', zone: [955, 90, 243, 212], text: 'Ajoutez ou enlevez les produits.' },
          { img: 'correction', zone: [1034, 732, 85, 52], text: 'Appuyez sur « Valider ».' },
          { img: 'correction-valider', zone: [428, 388, 424, 72], text: 'La caisse calcule ce qu\'il faut encaisser ou rendre.' },
          { img: 'correction-valider', zone: [646, 568, 206, 56], text: 'Choisissez espèces ou carte, puis confirmez.' },
        ],
      },
      {
        id: 'historique-annuler',
        title: 'Annuler et rembourser',
        steps: [
          { img: 'historique-detail', zone: [1154, 607, 89, 44], text: 'Ouvrez la vente, puis appuyez sur « Annuler ».' },
          { img: 'annuler-vente', zone: [428, 318, 424, 72], text: 'La caisse dit combien rendre, et comment.' },
          { img: 'annuler-vente', zone: [428, 446, 316, 96], text: 'Choisissez pourquoi.' },
          { img: 'annuler-vente', zone: [646, 566, 206, 56], text: 'Appuyez sur « Annuler ». Le tiroir s\'ouvre si vous rendez des espèces.' },
        ],
      },
    ],
  },
  {
    id: 'journee',
    title: 'Fin de journée',
    guides: [
      {
        id: 'ticket-x',
        title: 'Voir les ventes du jour',
        steps: [
          { img: 'accueil', zone: [1221, 299, 44, 42], text: 'Touchez ce bouton.' },
          { img: 'journee', zone: [178, 146, 924, 136], text: 'Ici : le total des ventes du jour.' },
          { img: 'journee', zone: [178, 349, 450, 215], text: 'Ici : les espèces, la carte et les titres resto.' },
          { img: 'journee', zone: [934, 186, 144, 56], text: '« Ticket X » donne un ticket des ventes. La caisse reste ouverte.' },
        ],
      },
      {
        id: 'ticket-z',
        title: 'Fermer la caisse le soir',
        steps: [
          { img: 'cloture', zone: [652, 349, 450, 70], text: 'Ici : l\'argent qu\'il devrait y avoir dans le tiroir.' },
          { img: 'cloture', zone: [937, 432, 128, 48], text: 'Comptez les billets et les pièces. Tapez le total ici.' },
          { img: 'cloture', zone: [652, 492, 450, 72], text: 'En rouge : il manque de l\'argent. Recomptez avant de fermer.' },
          { img: 'cloture', zone: [652, 580, 450, 80], text: 'Des livraisons pas réglées ? Validez-les d\'abord dans « Suivi ».' },
          { img: 'cloture', zone: [652, 676, 450, 56], text: 'À la toute fin seulement : « Clôturer · Ticket Z », puis « Confirmer ». Le ticket Z sort.' },
        ],
      },
    ],
  },
  {
    id: 'stocks',
    title: 'Ruptures',
    guides: [
      {
        id: 'rupture',
        title: 'Un produit est fini',
        steps: [
          { img: 'accueil', zone: [1221, 360, 44, 42], text: 'Touchez ce bouton.' },
          { img: 'stocks', zone: [412, 10, 575, 48], text: 'Cherchez le produit, ou choisissez une catégorie à gauche.' },
          { img: 'stocks', zone: [548, 155, 226, 94], text: 'Touchez le produit. Vert = disponible.' },
          { img: 'rupture', zone: [292, 80, 976, 167], text: 'Il passe en rouge, en haut : il n\'est plus vendu, ni à la borne ni sur l\'app.' },
          { img: 'rupture', zone: [310, 154, 226, 76], text: 'Le produit revient ? Touchez-le encore. Il redevient vert.' },
        ],
      },
    ],
  },
];

/** Questions fréquentes : chacune ouvre un tuto, parfois à une étape précise */
export const HELP_FAQ: { q: string; guide: string; step?: number }[] = [
  { q: 'Le client paie en deux fois', guide: 'deux-fois' },
  { q: 'Combien de monnaie rendre', guide: 'especes', step: 1 },
  { q: 'Je me suis trompé après avoir encaissé', guide: 'historique-modifier' },
  { q: 'Le client veut être remboursé', guide: 'historique-annuler' },
  { q: 'Une commande borne n\'est pas payée', guide: 'suivi-encaisser' },
  { q: 'Le client paiera plus tard', guide: 'attente' },
  { q: 'Refaire un ticket', guide: 'historique-voir', step: 3 },
  { q: 'Repas d\'un employé', guide: 'remise' },
  { q: 'Il n\'y a plus de frites', guide: 'rupture' },
  { q: 'Le livreur rapporte l\'argent', guide: 'livreur-retour' },
  { q: 'Fermer la caisse le soir', guide: 'ticket-z' },
];

export const findGuide = (id: string): { section: HelpSection; guide: HelpGuide } | null => {
  for (const section of HELP_SECTIONS) {
    const guide = section.guides.find(g => g.id === id);
    if (guide) return { section, guide };
  }
  return null;
};
