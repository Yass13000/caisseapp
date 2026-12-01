// Mise à jour automatique de la caisse Windows (exe).
//
// Les nouvelles versions sont publiées dans les « Releases » GitHub du dépôt de la caisse
// (npm run release). La caisse regarde au démarrage puis toutes les 4 heures, télécharge en
// arrière-plan, et n'installe JAMAIS pendant le service :
//   • quand la caisse est fermée (installation silencieuse à la fermeture) ;
//   • ou la nuit (3 h – 5 h) si personne n'a touché le PC depuis 20 minutes : installation
//     silencieuse puis la caisse se rouvre toute seule.
// Les réglages et les tickets hors ligne sont dans le dossier de l'utilisateur : rien n'est perdu.
// Version portable (Caisse.exe sans installation) : pas de mise à jour automatique possible.
import electron from 'electron';
import updaterPkg from 'electron-updater';

const { app, ipcMain, powerMonitor, BrowserWindow } = electron;
const { autoUpdater } = updaterPkg;

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const NIGHT_CHECK_MS = 10 * 60 * 1000;
const NIGHT_START = 3;
const NIGHT_END = 5;
const IDLE_SECONDS = 20 * 60;

const state = {
  enabled: false,
  status: 'idle',          // idle | checking | available | downloading | ready | uptodate | error | disabled
  version: app.getVersion(),
  newVersion: null,
  progress: 0,
  error: null,
  checkedAt: null,
};

const broadcast = () => {
  BrowserWindow.getAllWindows().forEach((w) => {
    if (!w.isDestroyed()) w.webContents.send('app-update:status', { ...state });
  });
};
const set = (patch) => { Object.assign(state, patch); broadcast(); };

const check = () => {
  if (!state.enabled) return;
  autoUpdater.checkForUpdates().catch((e) => set({ status: 'error', error: String(e?.message || e) }));
};

const installNow = () => {
  if (state.status !== 'ready') return false;
  // Silencieux, puis la caisse se rouvre
  setImmediate(() => autoUpdater.quitAndInstall(true, true));
  return true;
};

export function setupAutoUpdate() {
  ipcMain.handle('app-update:status', () => ({ ...state }));
  ipcMain.handle('app-update:check', () => { check(); return { ...state }; });
  ipcMain.handle('app-update:install', () => installNow());

  const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR;
  if (!app.isPackaged || process.platform !== 'win32' || isPortable) {
    state.status = 'disabled';
    return;
  }
  state.enabled = true;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = console;

  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: null }));
  autoUpdater.on('update-available', (info) => set({ status: 'downloading', newVersion: info?.version || null, progress: 0 }));
  autoUpdater.on('update-not-available', () => set({ status: 'uptodate', newVersion: null, checkedAt: new Date().toISOString() }));
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', progress: Math.round(p?.percent || 0) }));
  autoUpdater.on('update-downloaded', (info) => set({ status: 'ready', newVersion: info?.version || state.newVersion, progress: 100, checkedAt: new Date().toISOString() }));
  autoUpdater.on('error', (e) => set({ status: 'error', error: String(e?.message || e) }));

  // Premier contrôle un peu après le démarrage (la caisse s'affiche d'abord)
  setTimeout(check, 30 * 1000);
  setInterval(check, CHECK_EVERY_MS);

  // La nuit, PC inutilisé : on installe la version prête
  setInterval(() => {
    if (state.status !== 'ready') return;
    const h = new Date().getHours();
    if (h < NIGHT_START || h >= NIGHT_END) return;
    if (powerMonitor.getSystemIdleTime() < IDLE_SECONDS) return;
    installNow();
  }, NIGHT_CHECK_MS);
}
