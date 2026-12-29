// @ts-nocheck
// Quelle imprimante Windows est en fait une imprimante réseau, et peut-on lui parler directement ?
// Rien à régler : l'adresse vient du port Windows. Une imprimante ne passe en direct qu'après avoir répondu une fois.
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import electron from 'electron';
import { ADRESSE_RE, adresseDansNom, adresseLocale, etatDirect } from './liaisonDirecte.js';

const RELIRE_MS = 10 * 60000;
const fichier = () => path.join(electron.app.getPath('userData'), 'imprimantes-directes.json');

let connues = null; // nom → { ip, port, repond }
let luLe = 0;
let lecture = null;
const essais = new Map(); // nom → heure du dernier essai sans réponse

const charger = () => {
  if (connues) return connues;
  try { connues = JSON.parse(fs.readFileSync(fichier(), 'utf8')) || {}; } catch { connues = {}; }
  return connues;
};
const garder = () => { try { fs.writeFileSync(fichier(), JSON.stringify(connues)); } catch { /* relu au prochain démarrage */ } };

const SCRIPT = `
$ProgressPreference = 'SilentlyContinue'
$ports = @{}
try { Get-CimInstance Win32_TCPIPPrinterPort | ForEach-Object { if ($_.Protocol -eq 1) { $ports[$_.Name] = "$($_.HostAddress):$($_.PortNumber)" } } } catch {}
$liste = @(Get-CimInstance Win32_Printer | ForEach-Object { @{ nom = $_.Name; port = $_.PortName; adresse = $ports[$_.PortName] } })
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
ConvertTo-Json -Compress -InputObject $liste
`;

/** Ports Windows → adresses. Réponse de Windows : [{ nom, port, adresse }] */
export const adressesDepuisWindows = (liste) => {
  const res = {};
  for (const p of Array.isArray(liste) ? liste : []) {
    const m = String(p?.adresse || p?.port || '').match(ADRESSE_RE);
    if (p?.nom && m && adresseLocale(m[1])) res[p.nom] = { ip: m[1], port: Number(m[2]) || 9100 };
  }
  return res;
};

const lireWindows = () => {
  if (lecture) return lecture;
  lecture = new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { encoding: 'utf8', timeout: 15000, windowsHide: true }, (err, stdout) => {
        try {
          if (err) throw err;
          const vues = adressesDepuisWindows(JSON.parse(String(stdout).trim()));
          const avant = charger();
          connues = Object.fromEntries(Object.entries(vues).map(([nom, a]) => [nom, { ...a, repond: avant[nom]?.ip === a.ip && avant[nom]?.port === a.port && !!avant[nom]?.repond }]));
          garder();
        } catch (e) { console.warn('[Imprimantes] adresses non lues :', e?.message); }
        luLe = Date.now();
        resolve();
      });
  }).finally(() => { lecture = null; });
  return lecture;
};

/** Adresse directe d'une imprimante, ou null : elle passe alors par Windows comme avant. */
export async function adresseDirecte(nom) {
  const ecrite = adresseDansNom(nom);
  if (ecrite) return { ...ecrite, seule: true };
  if (process.platform !== 'win32' || !nom) return null;
  charger();
  if (!luLe && !connues[nom]) await lireWindows();
  else if (Date.now() - luLe > RELIRE_MS) void lireWindows();
  const a = connues[nom];
  if (!a) return null;
  if (a.repond) return a;
  if (Date.now() - (essais.get(nom) || 0) < RELIRE_MS) return null;
  const e = await etatDirect(a);
  if (!e.repond) { essais.set(nom, Date.now()); return null; }
  connues[nom] = { ...a, repond: true };
  garder();
  return connues[nom];
}

/** Une imprimante injoignable a peut-être changé d'adresse dans Windows */
export async function relireAdresse(nom, ancienne) {
  if (process.platform !== 'win32' || ancienne?.seule) return null;
  await lireWindows();
  const a = charger()[nom];
  return a && (a.ip !== ancienne.ip || a.port !== ancienne.port) ? adresseDirecte(nom) : null;
}

export const adressesConnues = () => Object.values(charger()).map((a) => a.ip);
export const prechauffer = () => { if (process.platform === 'win32') void lireWindows(); };
