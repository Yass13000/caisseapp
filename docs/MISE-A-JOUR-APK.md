# Mise à jour de l'appli Android (Caisse)

L'appli vérifie toutes les 3 heures s'il existe une nouvelle version, et à chaque ouverture des réglages.
Si oui, la ligne « Mise à jour » des réglages affiche la version. Un toucher télécharge l'APK, vérifie son empreinte
et sa signature, puis Android demande « Mettre à jour ? ». Pour finir, on touche « Ouvrir ».

## Publier une nouvelle version

1. Sur ce Mac, dans ce dépôt : `npm run release:apk -- --notes "Ce qui change"`
2. Le script monte la version (+1), construit l'APK signé avec la clé des magasins et vérifie l'identifiant et la signature.
   Il range une copie dans `~/Projets/APK/Caisse-<version>.apk`, puis l'envoie dans Supabase Storage
   (seau public `apk-releases/caisse/`, morceaux de 40 Mo). Le fichier `latest.json` est écrit en dernier.
3. Dans les 3 heures, chaque appareil affiche la nouvelle version dans ses réglages.

Pour republier la version actuelle sans monter le numéro, ajouter `--no-bump`.

## À savoir

- Installation à la main, sans clé USB : taper `caisseapp.vercel.app/apk` dans Chrome sur la tablette, ouvrir le fichier, Installer.
- La clé de signature est `~/.android/debug.keystore` (empreinte `1e85f2…4533`). Sans elle, plus aucune
  mise à jour n'est possible : il faut en garder une copie à l'abri.
- La toute première version qui contient ce module (1.6.0) doit être installée une fois à la main.
  Les versions plus anciennes n'ont pas la ligne « Mise à jour ».
- L'installation est refusée pendant une vente en cours (panier non vide).
- Si la connexion coupe, le fichier partiel est supprimé et la ligne affiche « Connexion coupée ». Il suffit de réessayer.
- Les réglages et l'appairage de l'appareil sont conservés après la mise à jour.
