// Publie une nouvelle version de la caisse Windows en une commande :  npm run release
//
//  1. numéro de version +1 (1.2.6 → 1.2.7) dans package.json ;
//  2. construction de l'installateur Windows ;
//  3. mise en ligne dans les « Releases » GitHub du dépôt : toutes les caisses installées la
//     téléchargent toute seules et l'installent hors service (voir electron/updater.js) ;
//  4. copie « Yaiba-Caisse-Setup.exe » : lien de téléchargement qui ne change jamais.
//
// Prérequis : être connecté à GitHub avec gh (gh auth login).
// Option : npm run release -- --no-bump  (publie la version actuelle sans l'augmenter)
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const run = (cmd, env = {}) => execSync(cmd, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
const out = (cmd) => execSync(cmd, { cwd: root, encoding: 'utf8' }).trim();
const REPO = 'Yass13000/caisseapp';
const FIXED_NAME = 'Yaiba-Caisse-Setup.exe';

let token = '';
try { token = out('gh auth token'); } catch { /* vérifié juste après */ }
if (!token) {
  console.error('Connexion GitHub absente : lancez « gh auth login » puis recommencez.');
  process.exit(1);
}

if (!process.argv.includes('--no-bump')) run('npm version patch --no-git-tag-version');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
console.log(`\nPublication de la caisse ${version}…\n`);

run('npx vite build');
run('npx electron-builder --win nsis --x64 --publish always', { GH_TOKEN: token });

// Lien fixe : même nom de fichier à chaque version
const built = path.join(root, 'release', `Yaiba-Caisse-Setup-${version}.exe`);
const fixed = path.join(root, 'release', FIXED_NAME);
fs.copyFileSync(built, fixed);
run(`gh release upload v${version} "${fixed}" --clobber --repo ${REPO}`, { GH_TOKEN: token });

console.log(`
Version ${version} en ligne.
  • Caisses déjà installées : mise à jour automatique (à la fermeture ou la nuit).
  • Nouvelle caisse : https://github.com/${REPO}/releases/latest/download/${FIXED_NAME}
Pensez à enregistrer le nouveau numéro de version : git commit -am "Caisse ${version}"
`);
