# Stands partagés — une borne, deux restaurants

Audit du 19 décembre 2026. Rien n'est en ligne : ce document décrit l'existant et la solution proposée.

---

## 1. Le besoin

Sur un stand, deux sociétés vendent le même menu avec **une seule borne**.

- Pour le client et la cuisine, **c'est un seul restaurant** : même menu, même fidélité, numéros de commande qui se suivent.
- Une commande de la borne apparaît sur **les deux caisses**.
- La caisse qui l'encaisse la fait entrer **dans son restaurant** : chiffre, rapport Z.
- L'écran cuisine et l'écran d'appel montrent **tout le stand**, sans distinction : les cuisiniers voient la même chose qu'aujourd'hui.
- Seule différence : deux sociétés, deux caissiers.

Le parcours d'une commande borne **non payée**, tel que voulu :

1. Le client commande à la borne et choisit « payer au comptoir ».
2. La commande arrive **sur les deux caisses** en même temps.
3. Un des deux caissiers l'encaisse : elle entre dans **son** restaurant (chiffre, session, rapport Z).
4. Elle **disparaît aussitôt de l'autre caisse**.
5. Elle **reste** sur l'écran cuisine et l'écran d'appel jusqu'à ce qu'elle soit prête puis servie, comme toute commande.

Une commande borne **payée par carte** va directement chez le **restaurant hôte**, sur son compte SumUp, comme aujourd'hui. Elle n'apparaît pas dans la liste « à encaisser » des caisses ; elle va en cuisine et à l'écran d'appel comme les autres.
- Rien ne doit changer pour les restaurants qui ne sont pas sur un stand.

## 2. Ce qui existe aujourd'hui

Tout est pensé pour **un appareil = un restaurant**.

| Pièce | Lien au restaurant | Où |
|---|---|---|
| Borne | `restaurant_id` dans le stockage local, une trentaine de lectures directes | `Project1-main/src/lib/loyaltyAccount.ts:14`, `CartContext.tsx:225` |
| Caisse | `getActiveRestaurantId()` | `Caisse/src/lib/supabaseClient.ts:31` |
| Écran cuisine | `pos_restaurant_id` dans le stockage local | `KDS/src/pages/KDS.tsx:673` |
| Écran d'appel | `call_screen_restaurant_id` | `ScreenCall/src/pages/CustomerOrderScreen.tsx:250` |
| Badge appareil | un badge = un restaurant (jeton `device_resto`) | `deviceBadge.ts` dans chaque appli |
| Droits en base | tout passe par `secu_ids_autorises()` : renvoie le restaurant du badge, ou ceux du compte connecté | fonction SQL |
| Signaux en direct | canal privé `commandes:<resto>` autorisé par `secu_ids_autorises()`, sinon `postgres_changes` filtré sur `restaurant_id` | `ordersLive.ts` (même fichier dans caisse, cuisine, écran d'appel) |

Points importants relevés :

1. **Les droits sont centralisés.** Les règles d'accès restrictives sur `orders`, `cash_sessions` et le canal `commandes:` reposent toutes sur `secu_ids_autorises()`. Une seule fonction à étendre suffit pour qu'un appareil voie un deuxième restaurant.
2. **Le hub des commandes accepte déjà plusieurs restaurants en même temps** (`ordersLive.ts:173`). Il suffit de l'appeler deux fois.
3. **Le numéro de commande** est donné par la base (`trg_orders_before_insert`), avec un compteur **par restaurant** (`restaurant_order_counters`). Deux restaurants d'un stand auraient tous les deux une B12 le même jour.
4. **La session de caisse** est rattachée à l'insertion : la session ouverte du restaurant de la commande. Le rapport Z compte **par session**.
5. **La fiche client** : une commande avec client exige une fiche `profiles (client, restaurant)` dans le même restaurant (clé étrangère). C'est ce qui a bloqué au premier essai du partage Big Goose.
6. **L'encaissement** d'une commande borne « au comptoir » est un simple `update` côté caisse (`OrderTrackerModal.tsx:196`, `Caisse.tsx:2483`), sans fonction en base.
7. **Le paiement carte à la borne** part sur le compte SumUp **du restaurant de la borne** (`sumup_settings`, ou le compte connecté dans l'appli Android). L'argent d'une commande payée par carte à la borne est donc déjà chez une société précise.
8. **Ticket cuisine** : une commande borne payée est imprimée par une caisse du même restaurant (`borneKitchenPrint.ts:262`) ; une commande « au comptoir » est imprimée par la caisse qui l'encaisse.
9. **Menu** : chaque restaurant a ses propres identifiants de produits, même avec un menu identique. Big Goose n'a pour l'instant aucun menu.
10. **La franchise existe déjà en base et fait exactement ce qu'il faut pour le menu et la fidélité** :
    - `franchise_main_id` rattache un restaurant à un restaurant principal (déjà utilisé par Regal Food's).
    - Des déclencheurs `zz_franchise_sync` recopient tout changement de catégories, produits, options, groupes d'options, ingrédients, images vers les autres restaurants du groupe.
    - `franchise_push_missing` copie d'un coup tout le menu vers un nouveau restaurant du groupe.
    - `franchise_find` retrouve le produit équivalent dans l'autre restaurant.
    - La fidélité est commune au groupe (`franchise_account_id`, `zz_franchise_sync_after_points`) : un client garde un seul solde de points.
    - Les codes promo, zones de livraison et horaires sont synchronisés aussi.
    - À vérifier au branchement : un compte « maître de franchise » voit les chiffres des restaurants du groupe (`franchise_overview`). Aucun compte de Big Hunks ou Big Goose ne doit avoir ce rôle, sinon une société verrait le chiffre de l'autre.

## 3. La solution proposée : le « stand »

### Le principe

- **Menu et fidélité : on réutilise la franchise.** Big Goose devient un restaurant de la franchise Big Hunks. Le menu est copié puis tenu identique automatiquement, la fidélité est commune. Rien à développer.
- On ajoute par-dessus la notion de **stand** : les restaurants d'une franchise qui partagent aussi une borne, une cuisine et un écran d'appel.
- **La borne reste liée à un seul restaurant**, l'« hôte » du stand. Elle ne change pas.
- Une commande « au comptoir » naît chez l'hôte, **en attente**, visible par toutes les caisses du stand.
- Au moment de l'encaissement, **une seule fonction en base** fait passer la commande chez le restaurant de la caisse qui encaisse, en une seule opération.
- Les numéros de commande se suivent sur tout le stand, quelle que soit la caisse ou la borne.
- La cuisine et l'écran d'appel affichent tout le stand comme un seul restaurant.
- Un restaurant sans stand : **aucun changement**, la colonne reste vide.

```
                 ┌── Caisse A (Big Hunks) ── encaisse → la commande devient A
Borne (hôte A) ──┤
                 └── Caisse B (Big Goose) ── encaisse → la commande devient B
                          │
              Écran cuisine et écran d'appel : A + B
```

### En base (le cœur, tout réversible)

| Élément | Rôle |
|---|---|
| Tables `stands (id, nom, restaurant_hote, actif)` et `stand_restaurants` | Qui est avec qui. L'hôte reçoit la borne et ses paiements carte. Rien n'est ajouté à `restaurants` |
| Fonction `stand_voit()` | Ajoute aux droits d'un appareil de stand les restaurants de son stand, **seulement pour les commandes** et le canal `commandes:` (voir 4 bis) |
| Règle de numérotation du stand | Nouveau déclencheur et nouvelle table, voir 4 bis |
| Table `stand_encaissements` | Garde la trace des commandes passées d'un restaurant à l'autre. Rien n'est ajouté à `orders` |
| Fonction `stand_encaisser(commande, paiement…)` | Voir ci-dessous |

La fonction `stand_encaisser` fait, en une seule opération :

1. Vérifie que la commande est encore à payer, non annulée, et que les deux restaurants sont du même stand.
2. Vérifie que la caisse appelante a bien une session ouverte.
3. Recopie la fiche client chez le restaurant qui encaisse si besoin. Le solde reste commun grâce à la fidélité de franchise, et les points de la commande sont crédités une seule fois.
4. Change `restaurant_id` et `session_id`, puis écrit le paiement (mode, montant espèces, transaction SumUp, caissier).
5. Garde le numéro de commande déjà affiché au client.

**La règle de numérotation.** Aujourd'hui, `trg_orders_before_insert` tient un compteur par restaurant (`restaurant_order_counters`), remis à zéro à l'ouverture de la caisse ou chaque jour à 5 h. Pour un restaurant d'un stand :

- Le compteur utilisé est **celui du restaurant hôte**, pour tous les restaurants du stand. Une commande borne, une vente à la caisse A ou à la caisse B prennent le numéro suivant de la même suite.
- La remise à zéro se fait à la **première ouverture de caisse du stand** de la journée, pas à chaque ouverture. Sinon, quand la deuxième société ouvre sa caisse, les numéros repartiraient de 1 au milieu du service.
- Le préfixe reste celui d'aujourd'hui (B pour la borne, celui de la caisse sinon).
- Le numéro est donné à la création et **ne change jamais**, même quand la commande passe d'un restaurant à l'autre à l'encaissement.
- Le compteur est pris sous verrou, comme aujourd'hui : deux commandes au même instant n'ont jamais le même numéro.
- Hors stand, la règle actuelle reste identique : le déclencheur actuel n'est pas modifié (voir 4 bis).

Si deux caissiers encaissent la même commande en même temps, le second reçoit « déjà encaissée » : la fonction verrouille la ligne.

**Pourquoi seulement les commandes dans les droits ?** Big Hunks et Big Goose sont deux sociétés. Leurs caisses doivent voir les commandes en attente du stand, mais pas les sessions de caisse ni les rapports Z de l'autre. Les clients, eux, sont déjà partagés par la fidélité commune.

### Caisse

- Le hub de commandes s'abonne aussi aux autres restaurants du stand.
- Le compteur « à encaisser » et le suivi montrent les commandes **borne en attente** du stand, avec le nom du restaurant d'origine en petit (style Studio : un mot, pas de badge coloré).
- Les ventes déjà payées par l'autre société n'apparaissent jamais.
- **Disparition de l'autre caisse** : quand B encaisse, la ligne change de restaurant. Le signal en direct part alors sur le canal de B, pas sur celui de A (`diffuser_commande` et le filtre `restaurant_id=eq.A` ne voient que la nouvelle valeur). C'est pourquoi chaque caisse écoute **tous** les restaurants du stand : la caisse A reçoit le signal par le canal de B, voit la commande payée et la retire de sa liste. La relecture de secours toutes les quelques minutes rattrape un signal perdu.
- Le bouton « Encaisser » appelle `stand_encaisser` pour une commande d'un autre restaurant, et garde l'`update` actuel pour les siennes.
- **Version 1** : une commande du stand s'encaisse seulement en ligne, car la synchro hors ligne ne sait pas encore changer de restaurant. Modifier son contenu avant d'encaisser est possible : `franchise_find` donne le produit équivalent chez la caisse qui encaisse.

### Écran cuisine

- Il garde son restaurant principal et charge la liste du stand au démarrage.
- Il charge les commandes avec `.in('restaurant_id', liste)` et s'abonne à chaque restaurant.
- La carte (produits, options, noms cuisine) est indexée par restaurant.
- **Aucun repère de restaurant** : les cuisiniers voient le stand comme un seul restaurant, comme aujourd'hui.
- Le bouton « Prêt » marche déjà : il écrit sur l'id de la commande, et les droits du stand l'autorisent.

### Écran d'appel

- Même principe, en lecture seule.
- Avec la règle de numérotation du stand, les numéros se suivent et ne se doublent jamais.

### Borne

**Aucun changement.** Elle reste liée au restaurant hôte :

- Commande « au comptoir » : elle naît chez l'hôte, en attente, et arrive sur les deux caisses.
- Commande payée par carte : elle part sur le compte SumUp de l'hôte et reste chez l'hôte, comme aujourd'hui.

### Onglet Stand dans l'admin

- L'onglet **Stand** n'apparaît que pour un restaurant rattaché à un stand. Ailleurs, l'admin ne change pas.
- Style Studio, deux lignes :
  - **Restaurant hôte** : celui de la borne. Il reçoit les paiements carte de la borne.
  - **Restaurant 2** : l'autre société du stand.
- Créer un stand ou y ajouter un restaurant reste réservé au super admin, comme la création de restaurant.
- En base : tables `stands` (hôte, actif) et `stand_restaurants`.

## 4. Les décisions à prendre

| Sujet | Le problème | Proposition |
|---|---|---|
| **Carte bancaire à la borne** | Décidé | Toujours chez le restaurant hôte, sur son compte SumUp. Aucun changement à la borne |
| **Fidélité** | Décidé | Commune, par la franchise |
| **Commande annulée sans paiement** | À qui la compter ? | Elle reste chez l'hôte, sans effet sur le chiffre |
| **Menu** | Décidé | Identique, par la franchise : copie complète au départ, puis synchronisation automatique |
| **Numéros** | Décidé | Une seule suite pour tout le stand, remise à zéro à la première ouverture de caisse du jour |
| **Hors ligne** | La synchro filtre par restaurant | Version 1 : encaissement d'une commande du stand uniquement en ligne |

## 4 bis. La garantie : rien ne change pour les restaurants actuels

Règle absolue : les restaurants actuels et les franchises actuelles (Regal Food's…) ne voient **aucune** différence. Le stand s'ajoute à côté, il ne modifie pas l'existant.

**En base : on ajoute, on ne réécrit pas.**

| Sujet | Comment on s'y prend sans toucher à l'existant |
|---|---|
| Numéros | On ne modifie pas `trg_orders_before_insert`. On ajoute un **deuxième déclencheur**, qui passe juste après lui et **ne fait rien si le restaurant n'est pas dans un stand**. Pour un stand, il remplace le numéro par celui de la suite du stand, tenue dans une **nouvelle table** `stand_order_counters`. `restaurant_order_counters` n'est pas touchée |
| Droits | On ne modifie pas `secu_ids_autorises()`, qui sert à tous les restaurants. On ajoute une nouvelle fonction `stand_voit(restaurant)`, qui répond **non tout de suite** si l'appareil n'est pas dans un stand. Les règles d'accès des commandes et du canal `commandes:` deviennent « règle actuelle **ou** `stand_voit` » : pour un restaurant hors stand, le résultat est exactement le même |
| Encaissement | Une **nouvelle** fonction `stand_encaisser`, appelée seulement par une caisse de stand. L'encaissement actuel ne change pas |
| Tables | Nouvelles tables seulement (`stands`, `stand_restaurants`, `stand_order_counters`, `stand_encaissements`). Aucune colonne ajoutée aux tables existantes |
| Franchise | Aucune ligne de code de franchise n'est modifiée. Pour Big Hunks et Big Goose, on se sert de la franchise telle qu'elle est (menu identique, fidélité commune) en remplissant `franchise_main_id` **sur Big Goose uniquement**. Les autres franchises ne sont pas concernées |

**Dans les applis : un aiguillage au démarrage.**

- Caisse, écran cuisine, écran d'appel et admin appellent `stand_du_restaurant(leur restaurant)`.
- **Vide, réponse nulle (tous les restaurants actuels)** : l'appli prend exactement le chemin de code d'aujourd'hui. Pas d'abonnement en plus, pas de requête différente, pas d'onglet en plus.
- **Un stand actif** : l'appli prend le nouveau chemin.
- Si cette lecture échoue (coupure), l'appli se comporte comme aujourd'hui.
- La borne n'est pas modifiée du tout.

**Comment on le prouve avant la mise en ligne :**

1. Avant et après les changements en base, on relève, pour chaque restaurant actuel :
   - les droits de chaque badge ;
   - le numéro que recevrait une commande ;
   - le nombre de commandes visibles.

   Les deux relevés doivent être **identiques**.
2. On teste la caisse, l'écran cuisine et l'écran d'appel sur un restaurant actuel : mêmes écrans, mêmes commandes, mêmes numéros.
3. Chaque changement en base est livré avec son **script d'annulation**, qui remet tout comme avant en une fois.
4. On n'active le stand que sur Big Hunks et Big Goose, et on garde l'ancienne version de chaque appli prête à être republiée.

## 5. Ce qui ne bouge pas

- Les restaurants sans stand : même code, mêmes droits, même numérotation.
- Le badge appareil et son service : inchangés. C'est la base qui élargit les droits à partir du restaurant du badge.
- Les rapports Z, la clôture et les statistiques : inchangés. La commande est déjà dans le bon restaurant et la bonne session quand ils la lisent.
- L'impression des commandes borne payées par carte : inchangée, faite par la caisse de l'hôte.

## 6. Ordre de travail

| Étape | Contenu | Effort |
|---|---|---|
| 0. Franchise | Rattacher Big Goose à Big Hunks et copier le menu (outils existants) | 1 heure |
| 1. Base | Stand, droits, règle de numérotation, `stand_encaisser`, script d'annulation | 1 jour |
| 2. Caisse | Abonnement au stand, liste « à encaisser », encaissement par la fonction | 1 à 2 jours |
| 3. Écran cuisine | Liste de restaurants, carte par restaurant, affichage unique | 1 jour |
| 4. Écran d'appel | Liste de restaurants | ½ jour |
| 5. Onglet Stand | Page dans l'admin (hôte, restaurant 2) | ½ jour |
| 6. Essais | Voir ci-dessous, puis Big Hunks + Big Goose en premier | 1 jour |

## 7. Essais à faire avant la mise en service

1. Une commande borne « au comptoir » apparaît sur les deux caisses en moins de 2 secondes.
2. Elle est encaissée par B : elle disparaît de la caisse A en moins de 2 secondes, reste à l'écran cuisine et à l'écran d'appel, et compte dans le Z de B, pas dans celui de A.
2 bis. Une commande payée par carte à la borne reste chez l'hôte, n'apparaît sur aucune caisse comme « à encaisser », et va en cuisine et à l'écran d'appel.
3. Deux caisses encaissent en même temps : une seule réussit.
4. Une commande avec client fidélité encaissée par B : le client voit le même solde à la borne, à la caisse A et à la caisse B, et ses points ne sont pas comptés deux fois.
4 bis. Un produit modifié chez Big Hunks apparaît modifié chez Big Goose.
5. La cuisine voit les commandes de A et B, et « Prêt » fonctionne sur les deux.
6. Les numéros se suivent sur le stand, sans doublon, y compris quand la deuxième caisse ouvre en plein service.
7. Un restaurant hors stand : aucune différence, mêmes requêtes, mêmes résultats.
8. La caisse de B ne voit ni les ventes payées, ni les sessions, ni les clients de A.
9. L'annulation du stand (colonne vidée) remet tout comme avant.

## 8. Avancement

**20 décembre 2026 — base de données en place, stand coupé.**

- `01-stands.sql` appliqué ; `01-stands-ANNULER.sql` prêt.
- Aucun stand n'existe encore : rien n'est actif.
- **Comparaison des droits** (`releve-droits.sql`) : 316 badges et comptes, mêmes commandes visibles avec les anciennes et les nouvelles règles (empreinte identique).
- **Essai complet sur deux restaurants fictifs, annulé à la fin** (`essai-stand.sql`) :
  - restaurant hors stand : numéro donné par la règle actuelle, inchangé ;
  - stand : B01 (borne hôte), C02 (caisse 2), B03 (borne), la deuxième caisse ouverte ne remet pas à zéro ;
  - la caisse 2 voit les 2 commandes de l'hôte, un badge d'un autre restaurant n'en voit aucune ;
  - encaissement par la caisse 2 : la commande passe chez elle, dans sa session, garde B01, trace écrite ;
  - deuxième encaissement : « déjà encaissée » ; appareil d'un autre restaurant : refusé.

**20 décembre 2026 — caisse prête, pas encore publiée.**

- `src/lib/stand.ts` : lecture du stand (`stand_du_restaurant`), gardée en mémoire et sur la caisse en cas de coupure.
- Compteur « à encaisser » (`Caisse.tsx`) et suivi des commandes (`OrderTrackerModal.tsx`) :
  - hors stand, mêmes requêtes et mêmes abonnements qu'avant ;
  - en stand, ils ajoutent les commandes **borne non payées** de l'autre restaurant et écoutent son canal, pour que la commande disparaisse dès que l'autre caisse l'encaisse.
- Encaissement d'une commande de l'autre restaurant : par `stand_encaisser` (carte, espèces, fractionné), avec la même protection contre la carte débitée deux fois.
- Une commande de l'autre restaurant ne se recharge pas dans le panier (« encaissez-la directement ») en version 1.
- Le nom du restaurant d'origine s'affiche en petit sur la ligne.
- Compilation et vérification d'encaissement passées. Lecture du stand essayée dans l'aperçu : null pour Big Hunks et Regal Food's (aucun stand actif).

**20 décembre 2026 — activation depuis Supabase.**

- Un stand = une ligne dans la table `stands` : `nom`, `restaurant_hote`, `restaurant_2`, `actif`.
- `stand_restaurants` se remplit tout seul depuis cette ligne (`02-stand-une-ligne.sql`).
- Case `actif` décochée : les deux restaurants fonctionnent exactement comme avant.
- Essai annulé à la fin : coupé = rien ne change (C01) ; coché = numéros communs (B01, C02) ; même restaurant deux fois refusé ; décoché = retour à la normale.
- Conseil : activer un stand avant l'ouverture du jour, la suite commune repart alors de 01 sans croiser les numéros déjà donnés.

**20 décembre 2026 — écran cuisine et écran d'appel prêts, pas encore publiés.**

- KDS (`src/lib/stand.ts` + `src/pages/KDS.tsx`) : en stand, commandes, carte, catégories et options lues pour tous les restaurants du stand ; abonnement à chacun. Aucune étiquette de restaurant. Hors stand : mêmes requêtes qu'avant.
- Écran d'appel (`src/lib/stand.ts` + `src/pages/CustomerOrderScreen.tsx`) : en stand, commandes de tous les restaurants, à partir de la caisse ouverte la première ; abonnement à chacun. Hors stand : inchangé.
- Une commande encaissée par le restaurant 2 change de restaurant : les écrans écoutent les deux, elle reste affichée.
- Compilation des deux applis passée. Rien de commité ni publié.

**20 décembre 2026 — master (SuperAd), onglet « Franchise & Stand » de la fiche restaurant.**

- Base (`03-master.sql`, appliqué) : `master_regroupement`, `master_franchise`, `master_stand`, réservées au super admin.
- Franchise : choisir le restaurant principal ; la carte du principal est reliée puis copiée (`franchise_relink`, `franchise_push_missing`). « Aucun » = restaurant seul.
- Stand : choisir le restaurant partagé, qui a la borne et les cartes, et la case Actif. « Aucun » = plus de stand.
- Rien ne change tant qu'on n'appuie pas sur « Appliquer » (avec confirmation).
- Essai annulé à la fin : stand créé, hôte inversé, double stand refusé, stand retiré, franchise reliée avec copie de la carte, détachée, intrus refusé.
- Onglet compilé, pas encore essayé connecté (connexion super admin nécessaire).

## 9. Vérification avant commit (20 décembre 2026)

| Contrôle | Résultat |
|---|---|
| Base : droits de lecture des 316 comptes, avant et après | Identiques |
| Base : numérotation hors stand | Inchangée (essai : C01 sans stand) |
| Caisse hors stand : compteur, suivi, encaissement, session | Mêmes requêtes et même chemin qu'avant (liste de partenaires vide) |
| Écran cuisine hors stand | Mêmes requêtes (filtre sur un seul restaurant), aucun abonnement en plus |
| Écran d'appel hors stand | Mêmes requêtes, même heure de départ |
| Master | Onglet à part ; rien ne change sans « Appliquer » ; super admin seulement |
| Seul ajout hors stand | Un appel `stand_du_restaurant` au démarrage de chaque écran, réponse vide |
| Compilation | Caisse (version commitée seule), écran cuisine, écran d'appel, master : sans erreur |
| Commit | Seulement les lignes du stand : les changements des autres sessions dans les mêmes fichiers restent non commités |

Pas encore essayé : un vrai stand actif avec deux caisses (aucun stand activé).

**20 décembre 2026 — créer le restaurant du stand en un clic (master).**

- Fiche restaurant, onglet « Franchise & Stand » : nom de l'autre société puis « Créer ».
- Base (`04-creer-restaurant-stand.sql`, appliqué) : `master_creer_restaurant_stand`, super admin seulement.
- Copie : fiche (logo, couleurs, modes, délais, TVA, adresse), toute la carte par la franchise (même carte et fidélité commune ensuite), images, zones de livraison, horaires, protection des commandes. Pas copiés : adresse web, domaine, infos légales (autre société).
- Le stand est créé coupé : on coche « Actif » avant l'ouverture des caisses.
- Refusé si le restaurant est déjà dans un stand ou dans une franchise de plusieurs restaurants : une franchise existante n'est jamais touchée.
- Essai sur Big Hunks, annulé à la fin : catégories 15/15, produits 82/82, options 56/56, groupes 17/17, liens produits 122/122, liens options 57/57, images 5/5, zones 2/2, horaires 7/7 ; carte de Big Hunks intacte ; rien n'est resté en base.
