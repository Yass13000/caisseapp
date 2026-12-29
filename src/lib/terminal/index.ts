// Terminaux que cette caisse sait utiliser. Nouvelle famille : un connecteur de plus ici, rien d'autre à changer.
import { getSelectedReader } from '@/services/sumupSolo';
import { caisseAp, terminalReseau } from './caisseAp';
import type { Connecteur } from './contrat';
import { sumupSolo } from './sumupSolo';

export * from './contrat';

/** Terminal de cette caisse. null : carte encaissée à la main, sans liaison */
export const terminalActif = (): Connecteur | null => {
  const reseau = terminalReseau();
  if (reseau) return caisseAp(reseau);
  const solo = getSelectedReader();
  return solo ? sumupSolo(solo.id, solo.name) : null;
};
