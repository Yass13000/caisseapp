// Surveille les imprimantes que la caisse joint directement (Windows, sans pilote) : plus de papier, capot,
// câble débranché… La caisse prévient avant qu'un ticket manque. Sans effet sur une version installée plus ancienne.
import { useEffect } from 'react';
import { toast } from '@/components/ui/sonner';

export interface EtatImprimante { role: 'caisse' | 'cuisine'; nom: string; direct: boolean; code?: string; message?: string; bientotFini?: boolean }

const TOUR_MS = 60000;
const RAPPEL_PAPIER_MS = 30 * 60000;
/** Envoyé quand une imprimante en panne remarche : les bons en attente partent tout de suite */
export const IMPRIMANTE_REVENUE = 'imprimante_revenue';

// En bas à gauche : l'alerte reste affichée sans couvrir les boutons de la vente
const position = 'bottom-left' as const;
const nomRole = (e: EtatImprimante, tous: EtatImprimante[]) =>
  tous.filter((x) => x.nom === e.nom).length > 1 ? 'Imprimante' : `Imprimante ${e.role}`;

export const lireEtatsImprimantes = async (): Promise<EtatImprimante[]> => {
  const lire = (window as any).electronAPI?.etatsImprimantes;
  if (!lire) return [];
  try { return (await lire()) || []; } catch { return []; }
};

export const useSurveillanceImprimantes = () => {
  useEffect(() => {
    const api = (window as any).electronAPI;
    if (!api?.etatsImprimantes) return;
    let arrete = false;
    const panne = new Map<string, string>();
    let rappelPapier = 0;

    const tour = async () => {
      const tous = (await lireEtatsImprimantes()).filter((e) => e.direct);
      if (arrete) return;
      const vus = new Set<string>();
      for (const e of tous) {
        if (vus.has(e.nom)) continue;
        vus.add(e.nom);
        const id = `imprimante-${e.nom}`;
        const avant = panne.get(e.nom) || '';
        if (e.code && e.code !== avant) {
          panne.set(e.nom, e.code);
          toast.error(`${nomRole(e, tous)} : ${String(e.message || 'en panne').replace(/^./, (c) => c.toLowerCase())}`, { id, position, duration: Infinity, cancel: { label: 'Fermer', onClick: () => {} } });
        } else if (!e.code && avant) {
          panne.delete(e.nom);
          toast.success(`${nomRole(e, tous)} : c'est bon`, { id, position, duration: 1500, cancel: undefined });
          window.dispatchEvent(new Event(IMPRIMANTE_REVENUE));
        }
        if (!e.code && e.bientotFini && Date.now() - rappelPapier > RAPPEL_PAPIER_MS) {
          rappelPapier = Date.now();
          toast.warning(`${nomRole(e, tous)} : papier bientôt fini`, { position, duration: 6000 });
        }
      }
    };

    // Un seul tour à la fois ; plus rapproché tant qu'une imprimante est en panne
    let minuteur: ReturnType<typeof setTimeout>;
    const suivant = (ms: number) => { minuteur = setTimeout(async () => { await tour(); if (!arrete) suivant(panne.size ? 10000 : TOUR_MS); }, ms); };
    suivant(8000);
    let dernierAvis = '';
    let avisLe = 0;
    const finAvis = api.surAvisImprimante?.((texte: string) => {
      if (texte === dernierAvis && Date.now() - avisLe < 10 * 60000) return;
      dernierAvis = texte; avisLe = Date.now();
      toast.warning(texte, { position, duration: 8000 });
    });
    return () => { arrete = true; clearTimeout(minuteur); finAvis?.(); };
  }, []);
};
