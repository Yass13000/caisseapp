#!/usr/bin/env node
// Publie une nouvelle version de l'APK Caisse : la caisse Android proposent la mise à jour dans leurs réglages.
//
//   npm run release:apk --                     version suivante (ex. 1.4.6 → 1.4.7), construite et publiée
//   npm run release:apk -- --notes "Texte"     avec une note de version
//   npm run release:apk -- --no-bump           republie la version actuelle de build.gradle
//   npm run release:apk -- --local DIR --base-url URL   essai : fichiers écrits dans DIR, sans envoi
//
// Étapes : numéro de version +1 → site compilé → APK construit → copié dans ~/Projets/APK →
// empreinte SHA-256 → découpé en morceaux de 40 Mo (limite de taille du stockage) → envoyé dans
// Supabase Storage (seau public « apk-releases ») → manifeste caisse/latest.json mis à jour EN DERNIER.
//
// Accès Supabase (dans .env.local, jamais affiché) : SUPABASE_SERVICE_ROLE_KEY, ou à défaut
// SUPABASE_ACCESS_TOKEN (jeton personnel : la clé de service est alors lue via l'API Supabase).

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const GRADLE = join(ROOT, 'android/app/build.gradle');
const APK_OUT = join(ROOT, 'android/app/build/outputs/apk/release/app-release.apk');
const DELIVERY_DIR = join(homedir(), 'Projets/APK');
const BUCKET = 'apk-releases';
const PREFIX = 'caisse';
const PART_SIZE = 40 * 1024 * 1024;
const APP_ID = 'com.project1.caisse';
// Empreinte du certificat des APK installés en magasin (clé « Android Debug » de ce Mac : ~/.android/debug.keystore)
const SIGNER_SHA256 = '1e85f297f7ebb6e2b0c6b0b203433ce6a955dbd2f190837eba9a7a53a3054533';
const JAVA_HOME = '/Applications/Android Studio.app/Contents/jbr/Contents/Home';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const NOTES = opt('--notes') || '';
const LOCAL_DIR = opt('--local');
const LOCAL_BASE = opt('--base-url');

const log = (m) => console.log(`\n▶ ${m}`);
const run = (cmd, cwd = ROOT, env = {}) => execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });

function readEnvLocal() {
  const out = {};
  const p = join(homedir(), 'Projets/Project1-main/.env.local');
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

// ---------- 0. Accès Supabase vérifié AVANT de toucher à la version ou de construire ----------
const env = { ...readEnvLocal(), ...process.env };
const SUPABASE_URL = (env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const ref = SUPABASE_URL.match(/^https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (!ref) throw new Error('VITE_SUPABASE_URL introuvable dans .env.local');

let serviceKey = LOCAL_DIR ? 'local' : env.SUPABASE_SERVICE_ROLE_KEY;
if (!serviceKey && env.SUPABASE_ACCESS_TOKEN) {
  // Jeton personnel : la clé de service est lue via l'API Supabase
  const r = await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}` } });
  if (r.ok) {
    const keys = await r.json();
    serviceKey = (keys.find((k) => k.name === 'service_role') || {}).api_key;
  }
}
if (!serviceKey) {
  console.error('\n✖ Aucun accès Supabase. Ajoutez dans .env.local : SUPABASE_SERVICE_ROLE_KEY=… (Supabase → Project Settings → API)');
  console.error('  Rien n’a été modifié (version et APK inchangés).');
  process.exit(1);
}
const H = { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey };


// ---------- 1. Numéro de version ----------
let gradle = readFileSync(GRADLE, 'utf8');
let code = Number(gradle.match(/versionCode\s+(\d+)/)[1]);
let name = gradle.match(/versionName\s+"([^"]+)"/)[1];
if (!flag('--no-bump')) {
  code += 1;
  const parts = name.split('.').map(Number);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  name = parts.join('.');
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${code}`).replace(/versionName\s+"[^"]+"/, `versionName "${name}"`);
  writeFileSync(GRADLE, gradle);
}
log(`Version ${name} (code ${code})`);

// ---------- 2. Construction ----------
log('Compilation du site et synchronisation Android');
run('npm run build');
run('npx cap sync android');
log('Construction de l’APK');
run('./gradlew assembleRelease -q', join(ROOT, 'android'), { JAVA_HOME });

// Contrôle : bonne appli, bonne version, même clé que les APK déjà installés
const BT = join(homedir(), 'Library/Android/sdk/build-tools');
const bt = existsSync(BT) ? join(BT, readdirSync(BT).sort().pop()) : '';
if (!bt) throw new Error('Outils Android introuvables (Android Studio → SDK Build-Tools)');
const badging = execSync(`"${bt}/aapt2" dump badging "${APK_OUT}"`).toString();
const pkg = badging.match(/package: name='([^']+)' versionCode='(\d+)'/);
if (!pkg || pkg[1] !== APP_ID || Number(pkg[2]) !== code) throw new Error(`APK inattendu : ${pkg && pkg[1]} ${pkg && pkg[2]}`);
const certs = execSync(`"${bt}/apksigner" verify --print-certs "${APK_OUT}"`, { env: { ...process.env, JAVA_HOME } }).toString();
if (!certs.includes(SIGNER_SHA256)) throw new Error('Clé de signature différente des APK installés : publication arrêtée');

const apk = readFileSync(APK_OUT);
const sha256 = createHash('sha256').update(apk).digest('hex');
const fileName = `Caisse-${name}.apk`;
mkdirSync(DELIVERY_DIR, { recursive: true });
copyFileSync(APK_OUT, join(DELIVERY_DIR, fileName));
log(`APK : ${join(DELIVERY_DIR, fileName)} (${(apk.length / 1048576).toFixed(1)} Mo, SHA-256 ${sha256.slice(0, 16)}…)`);

// ---------- 3. Découpage ----------
const chunks = [];
for (let i = 0; i < apk.length; i += PART_SIZE) chunks.push(apk.subarray(i, i + PART_SIZE));
const partPath = (i) => `${PREFIX}/${name}/part-${i + 1}.bin`;

// ---------- 4a. Essai local ----------
if (LOCAL_DIR) {
  const base = (LOCAL_BASE || '').replace(/\/+$/, '');
  if (!base) throw new Error('--base-url requis avec --local');
  chunks.forEach((c, i) => {
    const p = join(LOCAL_DIR, partPath(i));
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, c);
  });
  const manifest = { versionCode: code, versionName: name, sha256, size: apk.length, notes: NOTES, publishedAt: new Date().toISOString(), parts: chunks.map((_, i) => `${base}/${partPath(i)}`) };
  mkdirSync(join(LOCAL_DIR, PREFIX), { recursive: true });
  writeFileSync(join(LOCAL_DIR, PREFIX, 'latest.json'), JSON.stringify(manifest, null, 2));
  log(`Essai local écrit dans ${LOCAL_DIR} (${chunks.length} morceau(x))`);
  process.exit(0);
}

// ---------- 4b. Envoi Supabase ----------
log('Seau de stockage « apk-releases »');
const b = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
  method: 'POST',
  headers: { ...H, 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true }),
});
if (!b.ok && b.status !== 409 && b.status !== 400) throw new Error(`Création du seau : HTTP ${b.status} ${await b.text()}`);

async function upload(path, body, contentType, cacheControl) {
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': contentType, 'x-upsert': 'true', 'cache-control': cacheControl },
    body,
  });
  if (!r.ok) throw new Error(`Envoi de ${path} : HTTP ${r.status} ${await r.text()}`);
}

for (let i = 0; i < chunks.length; i++) {
  log(`Envoi du morceau ${i + 1}/${chunks.length}`);
  await upload(partPath(i), chunks[i], 'application/octet-stream', 'max-age=31536000');
}

const publicBase = `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}`;
const manifest = {
  versionCode: code,
  versionName: name,
  sha256,
  size: apk.length,
  notes: NOTES,
  publishedAt: new Date().toISOString(),
  parts: chunks.map((_, i) => `${publicBase}/${partPath(i)}`),
};

// Vérification : chaque morceau publié est bien lisible avant d'annoncer la version
for (const u of manifest.parts) {
  const r = await fetch(u, { method: 'HEAD' });
  if (!r.ok) throw new Error(`Morceau inaccessible après envoi : ${u} (HTTP ${r.status})`);
}

log('Publication du manifeste (proposée dans les réglages à la prochaine vérification)');
await upload(`${PREFIX}/${name}/manifest.json`, JSON.stringify(manifest, null, 2), 'application/json', 'max-age=31536000');
await upload(`${PREFIX}/latest.json`, JSON.stringify(manifest, null, 2), 'application/json', 'no-cache, max-age=0');

log(`Publié : version ${name} (code ${code}) → ${publicBase}/${PREFIX}/latest.json`);
console.log('  Réglages de l’appareil → Mise à jour → Installer.');
