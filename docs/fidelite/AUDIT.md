# Audit fidélité — 10 décembre 2026

Lecture seule : code des 3 applis + base `kuxtdjmgeyfmlgyaxpwd` (fonctions, déclencheurs, règles, données).
Aucune modification faite.

## Comment ça marche aujourd'hui

| Canal | Gain | Dépense | Annulation |
|---|---|---|---|
| Appli, CB en ligne | Serveur (`payments.ts`) : 2 pts/€ du montant payé, crédit par déclencheur à `is_paid` | Serveur, après paiement, lié à la commande | — |
| Appli, payé à la réception | `points_earned` calculé par le téléphone, crédité par la base à l'encaissement en caisse | Téléphone, après création, lié à la commande | — |
| Borne | `points_earned` calculé par la borne (articles hors remise), crédité à l'encaissement | `spend_loyalty_points` AVANT la commande, sans lien, sans historique | — |
| Caisse (comptoir) | Aucun : pas de client rattachable | Aucune | — |
| Livraison | Crédit au règlement (déclencheur + caisse, sans doublon) | Comme l'appli | — |
| Annulation payée (`pos_cancel_paid_order`) | Gain retiré | Récompenses rendues (si `rewardPoints` dans le détail) | OK |
| Annulation non payée (caisse) | Rien à retirer | Récompenses NON rendues | Trou |
| Suppression commande | Gain retiré | Rendues deux fois si le débit était lié | Trou |
| Correction payée (`pos_correct_paid_order`) | Jamais réajusté | Jamais réajusté | Trou |

Déclencheurs : `trigger_order_loyalty_payment`, `zz_franchise_points_on_payment` (orders),
`trg_handle_loyalty_on_delete`, `trg_guard_loyalty_points_writes`, `trg_update_profile_loyalty`,
`zz_franchise_sync_after_points`, `zz_franchise_profile_balance`.
Regal Food's : principal Martigues 14ca29fb, 3 magasins rattachés, tous protégés par badge.

## Trous

### Gain
1. Caisse : aucune vente au comptoir ne rapporte de points (aucun moyen d'identifier le client).
2. Points calculés par l'appareil, crus par la base. 3 règles différentes (appli : total livraison comprise ;
   borne : articles hors remise ; CB en ligne : montant payé). Toutes enseignes : 56 commandes payées avec écart
   (−13 pts en moyenne), 30 commandes payées d'un client inscrit à 0 point (appli 20, borne 10). Regal : 0 à ce jour.
3. Borne : fiche client absente sur le magasin → commande enregistrée sans client, points perdus sans alerte.
4. Commande payée corrigée en caisse : points jamais réajustés.
5. 5 045 commandes Regal sans client portent quand même des « points à gagner » (bruit dans les chiffres).

### Dépense
6. Borne : débit avant l'enregistrement de la commande. Commande ratée = points perdus. Débit sans numéro
   de commande, aucune ligne dans l'historique des récompenses (ni palier ni produit).
7. Historique des récompenses (`loyalty_redemption`) sans colonne commande. Toutes enseignes : 22 débits,
   tous sans commande ; 15 commandes avec récompense, aucune reliée à son débit.
8. Débits rangés sur le restaurant principal (Martigues) quel que soit le magasin : dépenses par magasin fausses.
9. 7 commandes avec récompense sans le nombre de points dans le détail (appli 4, borne 3) : rien à rendre en cas d'annulation.
10. Caisse : impossible de donner une récompense au comptoir.

### Annulation, remboursement
11. Commande non payée annulée en caisse : récompenses déjà débitées jamais rendues.
12. Suppression d'une commande : points rendus deux fois quand le débit était lié à la commande.
13. Restitutions enregistrées comme « points gagnés » : gonflent les points distribués.

### Suivi
14. ~~Soldes périmés~~ : vérifié ensuite, faux. Les fiches de magasin affichent le solde commun de la franchise, conforme au grand livre.
15. Historique des récompenses lisible seulement par le super admin, pas par le gérant.
16. Aucun écran de suivi (inscrits, points distribués/dépensés, récompenses, coût, actifs, évolution).
17. Hors des 13 magasins protégés, les points sont modifiables par le public (pas Regal).

## Chiffres Regal (4 magasins)
- 10 764 fiches clients, 82 clients ont des points, 93 commandes payées créditées sur 93.
- Points gagnés : Malpassé 2 196, Martigues 1 692, La Viste 907, Capelette 120.
- Aucune récompense utilisée depuis l'ouverture des paliers.
