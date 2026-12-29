// Ticket qui n'est pas sorti pendant une vente : reste signalé, avec la raison et « Réimprimer ».
import { toast } from '@/components/ui/sonner';

type Genre = 'caisse' | 'cuisine';
interface Rate { cle: string; genre: Genre; numero: string; ticket: any; imprimante?: string; raison: string }

let rates: Rate[] = [];
let enCours = false;
let message = 0;
let ouvert = false; // message à l'écran : complété sur place. Une fois touché il se ferme, le suivant prend un numéro neuf
const cleServie = (genre: Genre) => `ticket_${genre}_deja_sorti`;

// Poste sans imprimante (aucun ticket n'y est jamais sorti) : message court, comme avant, pas de rappel à chaque vente
export const dejaServie = (genre: Genre): boolean => {
  try { return localStorage.getItem(cleServie(genre)) === '1'; } catch { return true; }
};
export const noterServie = (genre: Genre) => {
  try { if (!dejaServie(genre)) localStorage.setItem(cleServie(genre), '1'); } catch { /* rappel seulement */ }
};

const raisonLisible = (e: unknown): string => {
  const r = String((e as any)?.message || e || '').trim();
  return /[éèà ]/.test(r) && !/invalid|error|failed/i.test(r) ? r : '';
};

const afficher = () => {
  if (rates.length === 0) return;
  if (!ouvert) { ouvert = true; message += 1; }
  const moi = message;
  const fermer = () => { if (moi === message) { ouvert = false; if (!enCours) rates = []; } };
  const nom = (r: Rate) => `${r.genre === 'cuisine' ? 'Bon cuisine' : 'Ticket client'} ${r.numero}`;
  toast.error(rates.length === 1 ? `${nom(rates[0])} non imprimé` : `${rates.length} tickets non imprimés`, {
    id: `tickets-rates-${moi}`,
    duration: Infinity,
    position: 'bottom-left', // en haut, il couvrait « À emporter » et les catégories jusqu'au toucher
    description: rates.length === 1 ? rates[0].raison || undefined : rates.slice(-4).map(nom).join(', '),
    onDismiss: fermer,
    action: { label: 'Réimprimer', onClick: () => { ouvert = false; void reimprimer(); } },
    cancel: { label: 'Fermer', onClick: fermer },
    cancelButtonStyle: { height: 44, padding: '0 14px', fontSize: 14 },
    actionButtonStyle: { height: 44, padding: '0 16px', fontSize: 14, fontWeight: 700 },
  });
};

/** Envoie un ticket à l'imprimante ; en cas d'échec il reste à l'écran jusqu'au toucher. */
export const imprimerTicket = async (genre: Genre, numero: string, ticket: any, imprimante?: string): Promise<boolean> => {
  let res: any;
  try {
    res = await (window as any).electronAPI.printReceipt(ticket, imprimante);
  } catch (e) {
    res = { success: false, error: e };
  }
  if (res?.success) { noterServie(genre); return true; }
  console.error(`Ticket ${genre} ${numero} non imprimé :`, res?.error);
  if (!dejaServie(genre) && !res?.printedGroups?.length) {
    toast.error(`Erreur avec l'imprimante ${genre}`, { duration: 1500 });
    return false;
  }
  // Bon réparti sur plusieurs imprimantes : seule la part ratée repartira
  const suite = res?.printedGroups?.length ? { ...ticket, skipGroups: res.printedGroups } : ticket;
  rates = [...rates, { cle: `${Date.now()}-${Math.random()}`, genre, numero, ticket: suite, imprimante, raison: raisonLisible(res?.error) }].slice(-20);
  if (!enCours) afficher();
  return false;
};

const reimprimer = async () => {
  if (enCours) return;
  enCours = true;
  const aRefaire = rates;
  rates = [];
  try {
    for (const r of aRefaire) await imprimerTicket(r.genre, r.numero, r.ticket, r.imprimante);
    if (rates.length === 0) { toast.success(aRefaire.length > 1 ? 'Tickets réimprimés' : 'Ticket réimprimé'); }
  } finally {
    enCours = false;
    afficher();
  }
};
