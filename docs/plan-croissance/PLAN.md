# Plan de croissance — de 10 à 500 restaurants

Version du 9 décembre 2026. Rien n'est appliqué.

## Point de départ (10 restaurants, mesures du 8 déc.)

| Mesure | Valeur |
|---|---|
| Requêtes | 167 000 / jour, 96,9 % réussies |
| Base | 121 Mo, commandes 31 Mo (21 000) |
| Connexions | 21 / 60, taille Micro (1 Go) |
| Temps réel | ~5 appareils par restaurant, 4 900 erreurs / jour |
| Sortie de données | 358 Go sur le mois (vidéos des bornes, corrigé) |

## Projection si on ne change rien

| | 10 | 100 | 500 |
|---|---|---|---|
| Requêtes / jour | 167 k | 1,7 M | 8,4 M |
| Pic du midi | ~15 / s | ~150 / s | ~700 / s |
| Appareils branchés en direct | 50 | 500 | 2 500 + clients des applis |
| Commandes / an | ~100 k | ~1 M | ~5 M |

Ce qui casse en premier, dans l'ordre :
1. **Le temps réel** : chaque changement de commande est vérifié pour chaque appareil abonné. À 2 500 abonnés, c'est le goulot.
2. **La taille Micro** : 1 Go de mémoire, déjà sollicitée à 10.
3. **Les fichiers** (images, vidéos) servis par Supabase : la sortie de données coûte et sature.
4. **Un seul point de panne** : Supabase cale, 500 restaurants s'arrêtent (cas du 5 décembre).

## Coût Supabase estimé (dollars / mois)

| | 10 | 100 | 500 |
|---|---|---|---|
| Abonnement Pro | 25 | 25 | 25 |
| Taille de base | Micro (offerte) | Medium 60 | Large 110 à XL 210 |
| Temps réel au-delà de 500 connexions | 0 | ~10 | ~20 à 30 |
| Divers (messages, sortie, disque) | ~0 | ~20 | ~50 à 150 |
| **Total** | **~25** | **~120** | **~300 à 500** |
| **Par restaurant** | 2,5 | ~1,2 | < 1 |

Tarifs relevés sur supabase.com/pricing ; temps réel et messages à revérifier.
**Conclusion : le coût n'est pas le problème. La fiabilité et la charge par appareil, si.**

## Mesure du 9 décembre (24 h, 161 000 requêtes)

| Source | Requêtes | Part |
|---|---|---|
| Relais du menu (cache 2 min) | 37 000 | 23 % |
| Caisse | 25 000 | 16 % |
| Préflights des navigateurs | 17 000 | 10 % |
| Écrans d'appel | 13 700 | 8 % |
| Applis client | 12 000 | 7 % |
| Écran cuisine | 8 500 | 5 % |
| Borne | 6 400 | 4 % |

- Écrans d'appel : relecture toutes les 30 s, nuit comprise. Corrigé, à publier.
- Relais du menu : premier poste. Cache à allonger avec une version du menu (phase 1).

## Diviser la charge par 2 (relevé du 9 déc., ~140 000 requêtes / 24 h)

| # | Poste | Aujourd'hui | Changement | Gain estimé |
|---|---|---|---|---|
| 1 | Relais du menu | 37 000 | Cache 2 → 15 min, renouvelé au signal « menu modifié » | −32 000 |
| 2 | Écrans d'appel | 15 000 | Relecture 30 s → 10 min si le direct marche (poussé le 9 déc.) | −12 500 |
| 3 | Photos des produits (applis client) | 7 800 | Gardées un an dans le téléphone (nom de fichier unique) | −6 000 |
| 4 | Caisse : session de caisse, commandes | 18 000 | Session gardée en mémoire, relue à l'ouverture ou la fermeture | −7 000 |
| 5 | Suivi de commande (applis client) | 5 600 | 20 s → 60 s, arrêt quand la commande est prête | −4 000 |
| 6 | Interrupteur de diffusion | 4 600 | Relu toutes les 5 → 30 min | −3 800 |
| 7 | Écran cuisine | 13 800 | Relecture 3 → 10 min si direct, menu par le relais | −4 000 |
| 8 | Préflights des navigateurs | 14 000 | Baissent avec les requêtes qu'ils précèdent | −5 000 |
| | **Total** | **~140 000** | | **≈ −74 000 (−50 %)** |

## Le plan en 4 phases

### Phase 0 — Mesurer et assainir (cette semaine, avant tout nouveau client)
- Relever les 20 appels les plus fréquents (journal API par chemin et par appareil).
- ~~Appliquer l'étape 20~~ : fait le 9 déc. à 15 h 48, sans incident.
- Passer en taille Small ou Medium (+5 à +50 $/mois), décision du gérant.
- Contrôler la sortie de données vers le 20 décembre.

### Phase 1 — Moins de bavardage (jusqu'à ~30 restaurants)
- **Menu publié en fichier** : à chaque modification du menu, un fichier par restaurant est publié sur un CDN.
  Borne, applis client et caisse le lisent là. Lectures du menu en base : presque zéro. Plus gros gain pour les applis des stores.
- **Images et vidéos sur un CDN** à sortie gratuite (Cloudflare R2 ou équivalent), images redimensionnées.
- **Diffusion du restaurant partout** à la place de l'écoute directe des tables (déjà commencé sur la caisse).
- **Chasse aux relectures régulières** : chaque minuterie qui interroge la base sans raison passe sur un signal.
- **Archivage** : commandes de plus de 90 jours dans une table d'archive, la table du jour reste petite.

### Phase 2 — La caisse, centrale du magasin (30 à 100 restaurants)
Le document `docs/moteur-hybride/CONCEPTION.md`, étapes 1 à 5 :
- 1 connexion par restaurant au lieu de 5 : charge temps réel divisée par 5.
- Le magasin continue par le wifi quand Supabase cale.

### Phase 3 — Flotte (100 à 500 restaurants)
- Taille Large, sauvegarde à la minute (PITR), réplique en lecture si besoin.
- Tableau de bord de la flotte : une ligne par restaurant (version, appareils, coupures du jour).
- Mise en service d'un restaurant automatisée (compte, menu, applis des stores).
- À 300+ : étudier un second projet Supabase par région. Pas avant.

## Ce qu'on ne fait pas
- Quitter Supabase ou l'héberger soi-même : économie faible, travail d'exploitation lourd.
- Découper en plusieurs bases dès maintenant : complexité sans besoin.
