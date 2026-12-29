// Passage de la page vers un terminal du réseau, fourni par l'application installée (Windows ou Android).
// FICHIER IDENTIQUE dans la borne et la caisse. Le passage ne connaît pas la langue du terminal :
// elle reste dans la page (caisseAp.ts), donc corrigeable en ligne sans réinstaller.
import { Capacitor, registerPlugin } from '@capacitor/core';

export interface Tuyau {
  /** envoye: false = rien n'est parti, prouvé. true = le terminal a pu recevoir la demande */
  ouvrir(o: { id: string; hote: string; port: number; donnees: string; delaiMs: number }): Promise<{ envoye: boolean; erreur?: string }>;
  /** Tout ce qui est arrivé après la position « depuis ». Attend au plus attenteMs. L'application garde la réponse */
  lire(o: { id: string; depuis: number; attenteMs: number }): Promise<{ donnees: string; ferme: boolean }>;
  fermer(o: { id: string }): Promise<unknown>;
}

const Natif = registerPlugin<Tuyau>('TerminalReseau');

/** null : application installée trop ancienne, ou page ouverte dans un navigateur */
export const tuyau = (): Tuyau | null => {
  const exe = (globalThis as any).window?.electronAPI?.terminalReseau;
  if (exe) return exe;
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('TerminalReseau') ? Natif : null;
};
