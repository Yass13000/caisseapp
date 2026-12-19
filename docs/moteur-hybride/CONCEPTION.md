# Moteur hybride — la caisse, centrale du magasin

Document de conception. Rien n'est en ligne. Version du 6 décembre 2026.

---

## 1. En une phrase

La caisse Windows devient la **centrale du magasin** : la borne, l'écran cuisine et l'écran d'appel
lui parlent par le wifi, elle parle à Supabase. Si la caisse ne répond plus, chacun parle directement
à Supabase comme aujourd'hui. Si Supabase ne répond plus, le magasin continue par le wifi.

## 2. Pourquoi

- Le 5 décembre, Supabase a calé deux fois en plein service : bornes, caisse et cuisine ne se parlaient plus.
- Aujourd'hui chaque appareil a sa propre connexion à Supabase : environ 5 par restaurant, 500 pour 100 restaurants.
- Avec la centrale : **une seule connexion par restaurant** en temps normal, et le magasin tient seul pendant une coupure.

## 3. Les rôles

| Qui | Rôle |
|---|---|
| **Supabase** | Le coffre-fort. La vérité finale : toute commande y finit toujours |
| **Caisse (.exe)** | La centrale. Reçoit, redistribue, garde un carnet sur disque, écrit dans Supabase |
| **Écran cuisine, borne, écran d'appel (APK / .exe)** | Les appareils. Parlent à la centrale, ou à Supabase si elle ne répond pas |

## 4. Les règles qui rendent tout sûr

1. **Supabase reste la vérité.** La centrale est un facteur rapide, jamais une deuxième base.
2. **Chaque commande a une référence unique créée par l'appareil qui la crée** (`checkout_reference`,
   déjà utilisée par la caisse hors ligne ; `sumup_checkout_id` pour la borne). Arrivée deux fois, elle n'est enregistrée qu'une fois.
3. **Une commande ne fait qu'avancer** : en attente → payée → en préparation → prête → servie.
   Si deux appareils ne sont pas d'accord, l'état le plus avancé gagne.
4. **Ce qui touche à l'argent ne s'écrase jamais.** Une commande payée ou annulée ailleurs n'est pas
   modifiée par une synchro tardive (règle déjà en place : `decideOfflineUpdate`).
5. **Rien n'est confirmé avant d'être écrit sur disque.** La centrale note dans son carnet, puis répond « reçu ».
6. **Un interrupteur par restaurant, coupé par défaut.** Coupé, tout fonctionne exactement comme aujourd'hui.

## 5. Les trois situations

### Tout va bien (presque tout le temps)

```
Borne ──┐                      ┌── Écran cuisine
        ├── wifi ── CAISSE ── wifi ┤
        │            │          └── Écran d'appel
        │         internet
        │            │
        └──────── SUPABASE (vérité)
```

- Un appareil fait quelque chose (nouvelle commande, « prête ») : il l'envoie à la caisse.
- La caisse le redistribue aussitôt aux autres appareils et l'écrit dans Supabase.
- Ce qui arrive par Supabase (site, appli client, autre caisse) est reçu par la caisse et redistribué.

### Supabase ou internet tombe

- Le magasin continue par le wifi : la borne envoie à la caisse, la caisse sert la cuisine et l'écran d'appel.
- La caisse note tout dans son carnet.
- Au retour, elle vide le carnet dans l'ordre, puis tous les appareils relisent leurs commandes.
- **Limite** : sans internet, la carte ne passe plus à la borne (paiement par le serveur). La borne propose « payer au comptoir ».
  Si seul Supabase tombe et qu'internet marche, la carte fonctionne.

### La caisse tombe (éteinte, plantée, en redémarrage)

- Chaque appareil s'en rend compte en 10 secondes au plus et se branche directement sur Supabase, comme aujourd'hui.
- Quand la caisse revient, ils repassent par elle tout seuls.

### Les deux en même temps

Comme une coupure d'aujourd'hui : chaque appareil garde ses commandes (files hors ligne déjà en place
sur la caisse et la borne), le ticket cuisine imprimé reste le dernier secours.

## 6. Comment les appareils trouvent la caisse

1. **Association, une seule fois** : dans les réglages de l'appareil, « Associer à la caisse ».
   La caisse affiche un code à 6 chiffres valable 2 minutes. L'appareil reçoit en échange une clé
   propre à lui, son adresse et l'empreinte du certificat de la caisse.
2. **Au quotidien** : l'appareil essaie l'adresse mémorisée.
3. **Si l'adresse a changé** (box redémarrée) : la caisse s'annonce toutes les 5 secondes sur le réseau
   du magasin (« centrale du restaurant X, port 47800 ») ; l'appareil la retrouve et met l'adresse à jour.
4. **Conseil d'installation** : réserver une adresse fixe pour le PC de caisse dans la box.

## 7. Sécurité

**Le blocage du navigateur** : une page HTTPS (nos applis chargées depuis Vercel) ne peut pas joindre une
adresse locale non sécurisée. On le contourne proprement, sans rien affaiblir :

| Solution | Avis |
|---|---|
| Page web qui se connecte elle-même en `ws://` | Impossible (contenu mixte, accès au réseau local bloqué par Chrome) |
| Certificat public par restaurant (nom de domaine par magasin) | Lourd : renouvellement tous les 90 jours sur 100 PC, DNS à gérer |
| `allowMixedContent` dans l'APK | Fonctionne sur Android seulement, affaiblit tout le site : non |
| **La coquille native fait la connexion** | **Retenu.** Nos appareils sont tous des APK ou des .exe |

Concrètement :

- **Connexion chiffrée** (`wss`) avec un certificat créé par la caisse elle-même. L'appareil ne fait
  confiance qu'à l'empreinte reçue à l'association : pas besoin d'autorité de certification.
- **Chaque appareil a sa clé**, révocable depuis la caisse (« Oublier cet appareil »).
- **À chaque connexion**, la caisse envoie un défi aléatoire, l'appareil répond avec sa clé : la clé ne circule jamais.
- **La centrale n'écoute que sur le réseau local** et refuse toute adresse extérieure.
- **Rien de plus n'est ouvert vers Supabase** : la caisse écrit avec ses droits actuels (badge, règles existantes).

## 8. Les messages échangés

Une connexion WebSocket par appareil, des messages JSON courts.

| Message | Sens | Contenu |
|---|---|---|
| `bonjour` / `defi` / `preuve` | les deux | association de la connexion, version du protocole |
| `etat` | caisse → appareil | toutes les commandes du jour (à la connexion ou sur demande) |
| `commande` | caisse → appareil | une commande créée ou modifiée, avec son numéro d'ordre `n` |
| `suppression` | caisse → appareil | une commande retirée |
| `nouvelle` | appareil → caisse | commande créée par la borne |
| `changement` | appareil → caisse | changement de statut (« prête », « servie »…) |
| `recu` | caisse → appareil | confirmation, après écriture dans le carnet |
| `sante` | caisse → appareil | toutes les 3 s : Supabase joignable ou non, dernier `n` |

- **Rien ne se perd** : chaque message de la caisse porte un numéro qui se suit. S'il en manque un,
  l'appareil demande `etat` et relit tout.
- **Chaque envoi d'un appareil porte une référence unique** : renvoyé deux fois, il n'est appliqué qu'une fois.
- **Pas de réponse `recu` en 3 secondes** : l'appareil écrit directement dans Supabase.

## 9. Bascules sans perdre de commande

- **Caisse → Supabase** : 3 messages `sante` manqués (10 s) → l'appareil ouvre son abonnement Supabase
  habituel (`ordersLive.ts`) et relit ses commandes (`RESYNC`, déjà en place).
- **Supabase → caisse** : la caisse répond de nouveau → l'appareil reçoit `etat`, le compare, puis ferme
  son abonnement Supabase après 30 s de stabilité (pas de va-et-vient).
- **Pendant la bascule** les deux chemins peuvent livrer la même commande : la référence unique et
  « l'état le plus avancé gagne » rendent ça sans effet.
- **Carnet de la caisse** : écrit comme la file hors ligne actuelle (`offlineStore.js` : fichier
  temporaire, `fsync`, copie de secours). Une ligne retirée du carnet seulement quand Supabase l'a acceptée.

## 10. Conflits pendant une coupure

| Cas | Règle |
|---|---|
| Deux statuts différents pour la même commande | Le plus avancé gagne |
| Commande payée ou annulée en ligne pendant la coupure | La version en ligne gagne, la caisse signale l'écart (comportement actuel) |
| Contenu modifié à deux endroits | Pendant une coupure, seule la caisse modifie le contenu d'une commande. Au retour : la règle hors ligne actuelle s'applique |
| Commande créée deux fois (wifi + Supabase) | Une seule, grâce à la référence unique |

**Numéro affiché au client** : aujourd'hui `order_number` est donné par la base. Pendant une coupure,
la caisse donne un numéro provisoire dans une plage réservée (par exemple 900 à 999), remplacé au retour.
À valider à l'étape 4 : comment le numéro est créé en base et si la plage ne gêne pas l'écran d'appel.

## 11. Où ça se branche dans le code

| Projet | Ajout |
|---|---|
| Caisse `electron/` | `centrale/serveur.js` (WebSocket, défi, carnet), `centrale/annonce.js` (annonce réseau), `centrale/certificat.js` |
| Caisse `electron/preload.js` | `window.electronAPI.centrale` : état, association, transmission des changements reçus de Supabase |
| Caisse page | La caisse transmet à la centrale ce que reçoit son abonnement `ordersLive`, et écrit dans Supabase ce que la centrale lui confie |
| KDS, écran d'appel, borne `ordersLive.ts` | Une troisième source, « centrale », prioritaire quand elle répond. Même fichier dans les trois projets |
| APK (Android) | Petit module natif `Centrale` : connexion `wss`, vérification de l'empreinte, messages vers la page |
| .exe (Electron) | Même chose dans le processus principal, exposé par le `preload` |

La page ne parle jamais directement au réseau local : elle passe par `window.centrale`
(Electron) ou le module Capacitor (Android), avec la même interface des deux côtés.

**Choix** : c'est la page de la caisse qui écrit dans Supabase (elle a déjà la session et le badge).
La partie Electron ne fait que le transport et le carnet. Si la page de la caisse se recharge,
la centrale se met en pause quelques secondes et les appareils passent sur Supabase.

## 12. Écrans de réglage (style Studio)

**Caisse → Réglages → Centrale**

| Ligne | Valeur |
|---|---|
| Centrale | interrupteur |
| Supabase | point + « Connecté » / « Coupé » |
| Appareils | « 3 connectés » › |
| Associer un appareil | › ouvre une fenêtre avec le code à 6 chiffres |
| En attente d'envoi | « 0 » |

**Écran cuisine / borne / écran d'appel → Réglages → Caisse**

| Ligne | Valeur |
|---|---|
| Passer par la caisse | interrupteur |
| Caisse | point + « Connectée » / « Introuvable » |
| Associer | › saisie du code |

Composants `StudioCard`, `StudioRow`, `StudioStatus`, `StudioSheet`, `StudioKeypad`. Pas d'icône, pas d'explication sous les lignes.

## 13. Maintenance de 50 à 100 centrales

- **Mise à jour** : avec la caisse, jamais pendant le service (règle déjà en place dans `updater.js`).
- **Version du protocole** dans `bonjour` : une caisse et un appareil de versions différentes se parlent
  tant que la version majeure est la même. Sinon, l'appareil passe sur Supabase et le signale.
- **Journal local** sur la caisse, tournant (7 jours) : connexions, bascules, carnet.
- **État de la flotte** (étape 6) : chaque centrale envoie un résumé toutes les 15 minutes
  (version, appareils connectés, bascules du jour, carnet). Une ligne par restaurant, rien de plus.
  Demande une petite table en base : à proposer à part, avec son script d'annulation.
- **Interrupteur à distance** (étape 6) : pouvoir couper la centrale d'un restaurant sans y aller.
- **Ouverture progressive** : un restaurant pilote, puis 5, puis tous. Retour en arrière = couper l'interrupteur.

## 14. Comment font les autres

À confirmer : ce sont des souvenirs de leur documentation publique, pas une vérification.

- **Toast** : le cloud est la référence. Les appareils ont un mode hors ligne ; sur le même réseau,
  les commandes continuent d'aller vers la cuisine et les imprimantes, et se synchronisent au retour.
  C'est le modèle le plus proche de celui-ci.
- **Square** : cloud d'abord, encaissement hors ligne appareil par appareil, avec un plafond et un risque de refus a posteriori.
- **Lightspeed** : l'ancienne gamme pour iPad reposait sur un serveur dans le restaurant ; la gamme actuelle est cloud,
  avec un mode hors ligne local.
- **Anciens systèmes (Micros, Aloha)** : serveur dans le magasin, en train de passer au cloud.

Tendance générale : **cloud comme vérité, relais local en secours**. C'est le choix de ce document.

## 15. Les étapes

Chaque étape est derrière l'interrupteur, testée dans un restaurant pilote, et s'annule en le coupant.

| # | Étape | Ce que ça apporte | Annulation |
|---|---|---|---|
| 0 | Préparation : réserver l'adresse du PC caisse dans la box du pilote, vérifier le type de `orders.id` et la création de `order_number` | Base saine pour la suite | Rien à annuler |
| 1 | **La caisse sert l'écran cuisine en lecture.** Le KDS garde aussi Supabase, les doublons sont ignorés | Commandes plus rapides en cuisine. Prototype de ce document | Interrupteur |
| 2 | Le KDS envoie « prête », « servie » à la caisse (Supabase si pas de réponse) | Le KDS marche pendant une coupure Supabase | Interrupteur |
| 3 | Le KDS coupe son abonnement Supabase tant que la caisse répond | Une connexion de moins par restaurant | Interrupteur |
| 4 | La borne envoie ses commandes à la caisse, numéros provisoires pendant une coupure | Les commandes borne arrivent en cuisine même sans Supabase | Interrupteur |
| 5 | L'écran d'appel passe par la caisse | Écran d'appel qui tient pendant une coupure | Interrupteur |
| 6 | État de la flotte, interrupteur à distance, ouverture à tous | Suivi des 100 restaurants | Interrupteur général |

**En parallèle, pour la version 1** : applis embarquées dans les APK et .exe, avec mise à jour automatique
de la partie web (et retour à la version précédente si la nouvelle plante). Sans ça, un appareil qui
redémarre pendant une coupure internet ne peut pas s'ouvrir, et le relais ne lui sert à rien.

**Recommandation complémentaire, hors code** : un routeur 4G de secours par magasin et une base Supabase
à la bonne taille. Simple et ça évite la plupart des coupures.

## 16. Prototype de l'étape 1

Périmètre limité, rien en ligne, rien en base :

- Caisse : `electron/centrale/` (serveur, défi, annonce), coupé par défaut (réglage local `centrale_active`).
- Caisse page : transmet à la centrale les changements reçus par `ordersLive`.
- KDS (.exe d'abord, plus simple à tester) : client dans le processus principal, source « centrale » dans `ordersLive.ts`, coupée par défaut.
- Test : deux machines sur le même wifi, commande créée en caisse, affichée au KDS ; puis caisse fermée → le KDS repasse sur Supabase ; puis wifi coupé côté caisse → reprise.

Ensuite seulement : module Android pour le KDS en APK.

## 17. Points ouverts

- `orders.id` : créé par la base ou par l'appareil ? Décide de la façon de créer une commande hors ligne (étape 4).
- Plage de numéros provisoires : à choisir avec l'écran d'appel.
- Restaurants avec plusieurs caisses : une seule est centrale (la première associée), les autres sont des appareils.
- Paiement carte sans internet à la borne : confirmer avec SumUp qu'aucun mode hors ligne n'est possible.
