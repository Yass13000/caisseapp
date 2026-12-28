// Recherche d'adresse et distance de livraison par la route.
// Fichier identique dans l'appli client et dans la caisse : toute correction se fait dans les deux.
// Le calcul de l'itinéraire est repris côté serveur (api/_lib/orderCheck.ts de l'appli).
// Sources publiques et gratuites : IGN (adresses, lieux, itinéraire) et Base Adresse Nationale.

const IGN = 'https://data.geopf.fr';
const BAN = 'https://plateforme.adresse.data.gouv.fr';
const RAYON_PAR_DEFAUT_KM = 20;

export interface Point { lat: number; lng: number }

export interface Adresse extends Point {
  id: string;
  /** « 12 Boulevard Chave », « Hôpital Nord » */
  nom: string;
  /** « 13005 Marseille » */
  detail: string;
  /** Ligne complète à écrire sur la commande */
  adresse: string;
  /** Numéro de l'adresse ; vide pour un lieu, ou une rue choisie sans en avoir tapé */
  numero: string;
  /** Lieu nommé : aucun numéro à exiger */
  lieu: boolean;
  /** À vérifier avec le client */
  doute: boolean;
  /** Le numéro tapé n'est pas dans la base : il est gardé, le point est placé au plus près */
  introuvable: boolean;
  /** Numéro réellement placé dans ce cas, vide si le point est au milieu de la rue */
  approche: string;
  volKm: number;
  /** Étage, bâtiment, « chez… » tapés avec l'adresse : à reporter dans le complément */
  complement: string;
}

interface Candidat extends Point {
  id: string;
  nom: string;
  detail: string;
  ville: string;
  cp: string;
  rue: string;
  numero: string;
  voieId: string;
  lieu: boolean;
  /** Lieu-dit de la base officielle : il peut avoir des numéros qu'elle ne connaît pas */
  lieuDit?: boolean;
  doute?: boolean;
  approche?: string;
}

export const volKm = (a: Point, b: Point) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

const json = async (url: string, delaiMs = 4000): Promise<any> => {
  // AbortController et non AbortSignal.timeout : absent des téléphones un peu anciens
  const controle = new AbortController();
  const minuteur = setTimeout(() => controle.abort(), delaiMs);
  try {
    const res = await fetch(url, { signal: controle.signal });
    if (!res.ok) throw new Error(`Service d'adresses : ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(minuteur);
  }
};

// ── Distance ────────────────────────────────────────────────────────────────

const trajets = new Map<string, number>();
const pause = (ms: number) => new Promise((fini) => setTimeout(fini, ms));

/** Distance par la route (trajet le plus court), ou null si le service ne répond pas. */
export const distanceRouteKm = async (depart: Point, arrivee: Point): Promise<number | null> => {
  const p = new URLSearchParams({
    resource: 'bdtopo-osrm', profile: 'car', optimization: 'shortest', getSteps: 'false', distanceUnit: 'kilometer',
    start: `${depart.lng},${depart.lat}`, end: `${arrivee.lng},${arrivee.lat}`,
  });
  const cle = p.toString();
  const connu = trajets.get(cle);
  if (connu !== undefined) return connu;
  // Le service refuse les appels trop rapprochés : une seconde tentative un peu plus tard suffit
  for (let essai = 0; essai < 2; essai++) {
    if (essai) await pause(1200);
    try {
      const d = await json(`${IGN}/navigation/itineraire?${cle}`);
      if (Number.isFinite(d?.distance)) {
        trajets.set(cle, Number(d.distance));
        return Number(d.distance);
      }
    } catch (e) {
      // Refus immédiat : nouvel essai. Service muet : on n'attend pas une seconde fois, vol d'oiseau
      if ((e as Error)?.name === 'AbortError') break;
    }
  }
  return null;
};

/** Distance qui fixe les frais : la route, et à défaut le vol d'oiseau. */
export const distanceLivraisonKm = async (restaurant: Point, client: Point) => {
  const route = await distanceRouteKm(restaurant, client);
  return route === null ? { km: volKm(restaurant, client), parRoute: false } : { km: route, parRoute: true };
};

// ── Lecture de la saisie ────────────────────────────────────────────────────

const ABREGE: Record<string, string> = {
  bd: 'boulevard', bld: 'boulevard', bvd: 'boulevard', av: 'avenue', ave: 'avenue', ch: 'chemin',
  imp: 'impasse', st: 'saint', ste: 'sainte', res: 'residence',
};
const VIDES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'au', 'aux']);
const norm = (t: unknown) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const mots = (t: unknown) => norm(t).split(' ').map((m) => ABREGE[m] || m).filter((m) => m.length > 1 && !VIDES.has(m));

// Ce que les gens tapent autour d'une adresse : abréviations, « n° », « 12-14 », « chez… », étage
const DEVELOPPE: Record<string, string> = {
  bd: 'boulevard', bld: 'boulevard', bvd: 'boulevard', boul: 'boulevard', av: 'avenue', ave: 'avenue', ch: 'chemin',
  che: 'chemin', imp: 'impasse', all: 'allée', pl: 'place', crs: 'cours', rte: 'route', trav: 'traverse',
  st: 'saint', ste: 'sainte', res: 'résidence',
};
const VOIE = '(?:rue|avenue|boulevard|chemin|traverse|impasse|allée|allee|place|cours|route|montée|montee|quai|square)';
const NUMERO = '\\d{1,4}\\s*(?:bis|ter|quater)?';
const AVANT_LA_PORTE = new RegExp(`^\\s*(?:chez|résidence|residence|immeuble|bâtiment|batiment|bât|bat)[\\s.].*?(?=\\b${NUMERO}[\\s,]+${VOIE}\\b)`, 'i');
const COMPLEMENT = /[\s,]+(?:bâtiment|batiment|bât|bat|appartement|appart|appt|apt|escalier|interphone|digicode|rdc|\d+\s*(?:er|e|ème|eme)\s+[ée]tage|[ée]tage|porte(?=\s*\d)|code(?=\s*\d))(?=[\s.,\d]|$).*$/i;
const DEUX_NUMEROS = new RegExp(`(^|\\s)(\\d{1,4})(?:\\s*[-/]\\s*\\d{1,4}(?=[\\s,])|\\s+\\d{1,4}(?=\\s+${VOIE}\\b))`, 'i');

export const nettoyer = (saisie: string) => {
  let t = saisie
    // « 12rue paradis », « 12 rueparadis » : mots collés
    .replace(/(\d)\s*(rue|avenue|boulevard|chemin|impasse|traverse)(?!lle\b)(?=\s|[a-zà-ÿ]{4})/i, '$1 $2 ')
    // « da'lexandrie » : l'apostrophe tapée une lettre trop tard
    .replace(/\b([dl])([aeiouyàâéèêëîïôûh])['’](?=[a-zà-ÿ])/gi, "$1'$2")
    .replace(/[\uD800-\uDFFF\u2600-\u27BF"«»“”!?;<>]+/g, ' ')
    .replace(/\b(?:numéro|numero|n\s*[°º]|n\.)\s*(?=\d)/gi, ' ')
    .replace(/(^|[\s,])([a-z]{2,4})\.?(?=[\s,]|$)/gi, (tout, avant, mot) => (DEVELOPPE[mot.toLowerCase()] ? avant + DEVELOPPE[mot.toLowerCase()] : tout))
    .replace(/(\d\s*(?:bis|ter)?\s+)r\.?(?=\s)/i, '$1rue')
    .replace(AVANT_LA_PORTE, '')
    .replace(DEUX_NUMEROS, '$1$2');
  const sansComplement = t.replace(COMPLEMENT, '');
  if (sansComplement.trim().length >= 3) t = sansComplement;
  return t.replace(/\s+/g, ' ').trim();
};

/** Ce que nettoyer() retire et qui sert au livreur */
export const complementDe = (saisie: string) => {
  const avant = saisie.match(AVANT_LA_PORTE)?.[0] || '';
  const apres = saisie.slice(avant.length).match(COMPLEMENT);
  const fin = apres && saisie.slice(avant.length, avant.length + apres.index!).trim().length >= 3 ? apres[0] : '';
  return [avant, fin].map((x) => x.replace(/^[\s,]+|[\s,]+$/g, '')).filter(Boolean).join(', ');
};

// « Rue du 8 Mai 1945 » : une année au bout d'un nom de rue n'est pas un numéro
const AVANT_UNE_ANNEE = /(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre|guerre|\b\d{4})[\s,]*$/i;

const lire = (q: string) => {
  const m = q.match(/^\s*(\d{1,4})\s*(bis|ter|quater|[a-d]\d{1,2}|[a-dt](?![a-zà-ÿ'’]))?(?![a-zà-ÿ\d])[\s,]*/i) || q.match(/[\s,]+(\d{1,4})\s*(bis|ter|quater|[a-d]\d{1,2}|[a-dt])?\s*$/i);
  const annee = m && m.index! > 0 && Number(m[1]) >= 1700 && AVANT_UNE_ANNEE.test(q.slice(0, m.index));
  if (!m || annee) return { numero: null as number | null, suffixe: '', reste: q.trim() };
  return { numero: Number(m[1]) as number | null, suffixe: (m[2] || '').toLowerCase(), reste: q.replace(m[0], ' ').trim() };
};

// Deux mots sont les mêmes au début près (frappe en cours) ou à une lettre près (faute)
const memeMot = (tape: string, lu: string) => {
  if (lu.startsWith(tape)) return true;
  if (tape.length < 4 || Math.abs(tape.length - lu.length) > 1) return false;
  let i = 0;
  while (i < tape.length && tape[i] === lu[i]) i++;
  if (tape.length === lu.length && tape[i] === lu[i + 1] && tape[i + 1] === lu[i] && tape.slice(i + 2) === lu.slice(i + 2)) return true;
  return tape.slice(i + 1) === lu.slice(i + 1) || tape.slice(i + 1) === lu.slice(i) || tape.slice(i) === lu.slice(i + 1);
};
// Mot exact = 1, début de mot ou faute d'une lettre = un peu moins (« pins » n'est pas « pinsons »)
const couverture = (cherches: string[], texte: string) => {
  const lus = mots(texte);
  const valeur = (m: string) => (lus.includes(m) ? 1 : lus.some((l) => memeMot(m, l)) ? 0.9 : 0);
  return cherches.length ? cherches.reduce((somme, m) => somme + valeur(m), 0) / cherches.length : 1;
};
// Part du nom de la rue réellement tapée : « Rue Paradis » passe devant « Rue Villas Paradis »
const precision = (cherches: string[], nom: string) => {
  const lus = mots(nom);
  return lus.length ? lus.filter((l) => cherches.some((m) => memeMot(m, l))).length / lus.length : 0;
};

// ── Sources ─────────────────────────────────────────────────────────────────

const premier = (v: unknown): string => String((Array.isArray(v) ? v[0] : v) || '');

// Adresses officielles
const adresses = async (q: string, centre: Point | null, filtres: Record<string, string> = {}): Promise<Candidat[]> => {
  const p = new URLSearchParams({ q, limit: '8', autocomplete: '1', ...filtres });
  if (centre) { p.set('lat', String(centre.lat)); p.set('lon', String(centre.lng)); }
  const d = await json(`${IGN}/geocodage/search?${p}`);
  // Une commune seule (« Allauch ») n'est pas une adresse de livraison
  return (d.features || []).filter((f: any) => f.properties.type !== 'municipality').map((f: any): Candidat => {
    const o = f.properties;
    return {
      id: String(o.id), nom: o.name, detail: `${o.postcode || ''} ${o.city || ''}`.trim(), ville: o.city || '', cp: o.postcode || '',
      rue: o.type === 'housenumber' ? o.street || o.name : o.name, numero: o.housenumber || '',
      voieId: o.type === 'street' || o.type === 'housenumber' ? String(o.id).split('_').slice(0, 2).join('_') : '',
      lieu: o.type === 'locality', lieuDit: o.type === 'locality',
      lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
    };
  });
};

// Lieux (gares, hôpitaux, écoles, résidences)
const lieux = async (q: string, centre: Point): Promise<Candidat[]> => {
  const p = new URLSearchParams({ q, limit: '8', index: 'poi', lat: String(centre.lat), lon: String(centre.lng) });
  const d = await json(`${IGN}/geocodage/search?${p}`);
  // La commune ou l'arrondissement ne sont pas des endroits où livrer
  const communes = ['commune', 'arrondissement municipal'];
  return (d.features || []).filter((f: any) => !communes.some((c) => [f.properties.category].flat().includes(c))).map((f: any, i: number): Candidat => {
    const o = f.properties;
    // « Marseille 10e Arrondissement » s'écrit « Marseille » sur une commande
    const ville = premier(o.city).replace(/\s+\d+(er|e|ème)\s+arrondissement$/i, ''), cp = premier(o.postcode);
    return {
      id: `lieu-${premier(o.extrafields?.cleabs) || i}`, nom: premier(o.name) || o.toponym,
      detail: `${cp} ${ville}`.trim(), ville, cp, rue: '', numero: '', voieId: '', lieu: true,
      lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
    };
  });
};

// Ville du restaurant : les adresses de sa ville passent devant les homonymes d'ailleurs
const villes = new Map<string, Promise<{ ville: string; departement: string }>>();
const villeDe = (p: Point) => {
  const cle = `${p.lat},${p.lng}`;
  if (!villes.has(cle)) {
    villes.set(cle, json(`${IGN}/geocodage/reverse?lon=${p.lng}&lat=${p.lat}&limit=1`)
      .then((d) => {
        const o = d.features?.[0]?.properties || {};
        return { ville: String(o.city || ''), departement: String(o.postcode || '').slice(0, 2) };
      })
      .catch(() => { villes.delete(cle); return { ville: '', departement: '' }; }));
  }
  return villes.get(cle)!;
};

// ── Fautes de frappe ────────────────────────────────────────────────────────

const GENRES = new Set(['rue', 'avenue', 'boulevard', 'chemin', 'traverse', 'impasse', 'allee', 'place', 'cours', 'route', 'voie', 'quai', 'square', 'montee']);

// Nombre de lettres à changer, ajouter, retirer ou échanger pour passer d'un mot à l'autre
const lettres = (a: string, b: string) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[a.length]![b.length]!;
};

// Écart entre les mots tapés et un nom de rue ; null si l'un d'eux n'y ressemble pas
const ecartNom = (tapes: string[], nom: string) => {
  const lus = mots(nom);
  let total = 0;
  for (const m of tapes) {
    // Mot entier, ou son début quand la frappe est en cours
    const e = Math.min(...lus.map((l) => Math.min(lettres(m, l), m.length >= 4 ? lettres(m, l.slice(0, m.length)) + 0.5 : 9)));
    if (!(e <= (m.length >= 7 ? 2.5 : m.length >= 4 ? 1.5 : 0))) return null;
    total += e;
  }
  return total;
};

// La recherche officielle n'a rien de ressemblant : on retrouve la bonne rue, fautes comprises
const corrigerRue = async (tapes: string[], centre: Point, ville: string, departement: string): Promise<string | null> => {
  const cles = tapes.filter((m) => !GENRES.has(m));
  const long = [...cles].sort((a, b) => b.length - a.length)[0] || '';
  if (long.length < 4) return null;
  type Piste = { nom: string; lat: number; lng: number };
  // Complétion de l'IGN : tolère une lettre oubliée
  const completion = (text: string) => {
    const p = new URLSearchParams({ text, type: 'StreetAddress', maximumResponses: '15' });
    if (departement) p.set('terr', departement);
    return json(`${IGN}/geocodage/completion?${p}`).then((d): Piste[] => (d.results || [])
      .filter((r: any) => norm(r.city) === norm(ville))
      .map((r: any) => ({ nom: String(r.street || ''), lat: Number(r.y), lng: Number(r.x) })));
  };
  const rues = (debut: string): Promise<Piste[]> => adresses(debut, centre, { city: ville, type: 'street', limit: '50' });
  const meilleure = async (demandes: Promise<Piste[]>[]) => (await Promise.allSettled(demandes))
    .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .map((x) => ({ ...x, ecart: ecartNom(cles, x.nom), enTrop: mots(x.nom).filter((l) => !GENRES.has(l)).length }))
    .filter((x) => x.ecart !== null)
    .sort((a, b) => a.ecart! - b.ecart! || a.enTrop - b.enTrop || volKm(centre, a) - volKm(centre, b))[0]?.nom || null;

  const trouvee = await meilleure([
    completion(tapes.join(' ')),
    completion(cles.join(' ')),
    // Rues de la ville qui commencent comme le mot tapé
    ...[4, 3].map((n) => rues(long.slice(0, n))),
  ]);
  if (trouvee) return trouvee;
  // Deux lettres inversées ou une lettre en trop au début du mot : les mots voisins sont essayés
  const voisins = new Set<string>();
  for (let i = 0; i < long.length - 1; i++) voisins.add(long.slice(0, i) + long[i + 1] + long[i] + long.slice(i + 2));
  for (let i = 0; i < long.length; i++) voisins.add(long.slice(0, i) + long.slice(i + 1));
  voisins.delete(long);
  // Par petits paquets, et on s'arrête dès qu'une rue ressemble : le service coupe les rafales
  const essais = [...voisins].slice(0, 12);
  for (let i = 0; i < essais.length; i += 4) {
    const nom = await meilleure(essais.slice(i, i + 4).map(rues));
    if (nom) return nom;
  }
  return null;
};

// Tous les numéros d'une rue, gardés en mémoire
const voies = new Map<string, Promise<any[]>>();
const numerosDe = (id: string) => {
  if (!voies.has(id)) {
    voies.set(id, json(`${BAN}/lookup/${id}`)
      .then((d) => d.numeros || [])
      .catch(() => { voies.delete(id); return []; }));
  }
  return voies.get(id)!;
};

type Saisie = ReturnType<typeof lire>;

// Numéro pas encore trouvé : on le cherche dans toute la rue, sinon on prend le plus proche et on le dit
const completer = async (saisie: Saisie, rue: Candidat, parties: Candidat[]): Promise<Candidat | null> => {
  const voulu = saisie.numero!;
  const ids = [...new Set(parties.filter((x) => x.voieId && x.ville === rue.ville && norm(x.rue) === norm(rue.rue)).map((x) => x.voieId))];
  const tous = (await Promise.all(ids.map(numerosDe))).flat().filter((n: any) => n.position?.coordinates);
  // Même côté de la rue d'abord (pair ou impair), puis le numéro le plus proche
  const ecart = (n: any) => Math.abs(n.numero - voulu) + ((n.numero - voulu) % 2 ? 10 : 0) + ((n.suffixe || '') === saisie.suffixe ? 0 : 0.5);
  const n = tous.sort((a: any, b: any) => ecart(a) - ecart(b))[0];
  if (!n) return null;
  const exact = n.numero === voulu && (n.suffixe || '') === saisie.suffixe;
  const tape = `${voulu}${saisie.suffixe}`;
  const cp = n.codePostal || rue.cp;
  return {
    id: String(n.id || `${ids[0]}-${tape}`), nom: `${tape} ${rue.rue}`, ville: rue.ville, cp, rue: rue.rue, numero: tape,
    voieId: rue.voieId, lieu: false, detail: `${cp} ${rue.ville}`.trim(),
    lng: n.position.coordinates[0], lat: n.position.coordinates[1],
    doute: !exact, approche: exact ? '' : `${n.numero}${n.suffixe || ''}`,
  };
};

// ── Recherche ───────────────────────────────────────────────────────────────

export interface OptionsRecherche {
  /** Position du restaurant */
  centre?: Point | null;
  /** Rayon autour du restaurant, à vol d'oiseau */
  rayonKm?: number | null;
  limite?: number;
}

export const chercherAdresses = async (tapee: string, options: OptionsRecherche = {}, corriger = true): Promise<Adresse[]> => {
  const { centre = null, rayonKm = null, limite = 6 } = options;
  // Le service refuse les demandes trop longues
  const q = nettoyer(tapee).slice(0, 150);
  if (q.length < 3) return [];
  const { ville, departement } = centre ? await villeDe(centre) : { ville: '', departement: '' };
  const saisie = lire(q), cherches = mots(saisie.reste), numero = saisie.numero;
  const dansLaVille = ville ? { city: ville } : null;
  const voulu = `${numero}${saisie.suffixe}`;
  // Numéro tapé après la rue : remis devant, c'est ainsi que les adresses sont rangées
  const demande = numero !== null ? `${voulu} ${saisie.reste}` : q;

  // Une grande rue est partagée entre plusieurs codes postaux : on la cherche aussi sans celui écrit,
  // sinon un mauvais arrondissement place le numéro au mauvais bout de la rue
  const sansCp = (texte: string) => texte.replace(/\b\d{5}\b/g, ' ').replace(/\s+/g, ' ').trim();
  const demandes: Promise<Candidat[]>[] = [adresses(demande, centre)];
  if (dansLaVille) demandes.push(adresses(demande, centre, dansLaVille));
  if (numero !== null && sansCp(demande) !== demande.trim()) demandes.push(adresses(sansCp(demande), centre, dansLaVille || {}));
  if (dansLaVille && numero !== null && sansCp(saisie.reste).length >= 3) demandes.push(adresses(sansCp(saisie.reste), centre, { ...dansLaVille, type: 'street' }));
  if (centre) demandes.push(lieux(demande, centre));
  const reponses = await Promise.allSettled(demandes);
  if (reponses.every((r) => r.status === 'rejected')) throw new Error('Recherche d’adresse indisponible');

  const rayon = rayonKm && rayonKm > 0 ? rayonKm : RAYON_PAR_DEFAUT_KM;
  let tout = reponses.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .filter((x) => x.nom && (!centre || volKm(centre, x) <= rayon) && !(x.lieu && ville && norm(x.nom) === norm(ville)));

  const chezNous = (x: Candidat) => !!ville && norm(x.ville).startsWith(norm(ville));
  const numeroDe = (x: Candidat) => norm(x.numero).replace(/ /g, '');
  // Bretelles, escaliers et parkings : jamais devant le lieu lui-même, sauf si on les demande
  const annexesDemandees = /bretelle|escalier|tunnel|parking|sortie/.test(norm(q));
  const annexe = (x: Candidat) => !annexesDemandees
    && /^(bretelle|escalier|tunnel|parking|echangeur|sortie|voie d acces|voie de liaison|voie sans nom)\b/.test(norm(x.nom));
  const juger = (x: Candidat) => {
    const adresse = !x.lieu;
    const trouve = couverture(cherches, `${x.nom} ${x.detail} ${x.ville}`);
    return [
      annexe(x) ? 0 : 1,
      // À une faute près, la ville du restaurant passe devant le mot exact d'une autre commune
      trouve >= 0.9 ? 1 : trouve,
      numero !== null && adresse ? 1 : 0,
      chezNous(x) ? 1 : 0,
      trouve,
      numero !== null && x.rue ? precision(cherches, x.rue) : 0,
      numero !== null ? (numeroDe(x) === voulu && !x.doute ? 1 : 0) : (norm(x.nom) === norm(q) ? 1 : 0),
      numero !== null ? 0 : couverture(cherches, x.nom),
      numero !== null ? 0 : mots(q).length / (mots(x.nom).length || 1),
      -(centre ? volKm(centre, x) : 0),
    ];
  };
  const comparer = (a: Candidat, b: Candidat) => {
    const ja = juger(a), jb = juger(b);
    for (let i = 0; i < ja.length; i++) if (ja[i] !== jb[i]) return jb[i]! - ja[i]!;
    return 0;
  };
  tout.sort(comparer);

  // Aucun résultat ne ressemble à ce qui est tapé : faute de frappe probable
  const motsRue = cherches.filter((m) => !/^\d{5}$/.test(m) && m !== norm(ville));
  if (corriger && centre && ville && !tout.some((x) => couverture(motsRue, `${x.nom} ${x.detail}`) >= 0.9)) {
    const rueVoisine = await corrigerRue(motsRue, centre, ville, departement);
    if (rueVoisine) {
      const porte = numero !== null ? `${numero}${saisie.suffixe} ` : '';
      // Service saturé pendant la correction : on garde ce qui avait été trouvé
      const corriges = await chercherAdresses(`${porte}${rueVoisine} ${ville}`, options, false).catch(() => [] as Adresse[]);
      // Signalés « à vérifier » : ce n'est pas exactement ce qui a été tapé
      if (corriges.length) return corriges.map((x) => ({ ...x, doute: true, complement: complementDe(tapee) }));
    }
  }

  if (numero !== null && centre) {
    const rue = tout.find((x) => x.voieId && chezNous(x) && couverture(motsRue, `${x.rue} ${x.ville}`) === 1);
    const exact = rue && tout.some((x) => numeroDe(x) === voulu && norm(x.rue) === norm(rue.rue) && chezNous(x));
    const trouve = rue && !exact ? await completer(saisie, rue, tout) : null;
    if (trouve) tout = [trouve, ...tout].sort(comparer);
  }
  // La porte est trouvée (ou placée au plus près) : le « milieu de la rue » de la même rue disparaît
  if (numero !== null) {
    const portes = tout.filter((x) => numeroDe(x) === voulu);
    tout = tout.filter((x) => !(x.voieId && !x.numero && portes.some((y) => y.ville === x.ville && norm(y.rue) === norm(x.rue))));
  }

  // Avec un numéro, on cherche une porte : un parking ou une voie sans nom ne sont pas proposés
  if (numero !== null && tout.some((x) => !annexe(x))) tout = tout.filter((x) => !annexe(x));
  // Une porte est trouvée : les lieux du coin (bureaux, arrêts, postes) n'encombrent pas la liste
  if (numero !== null && tout.some((x) => !x.lieu && numeroDe(x) === voulu)) tout = tout.filter((x) => !x.lieu);

  const garde: Candidat[] = [];
  for (const x of tout) {
    if (!garde.some((y) => norm(y.nom) === norm(x.nom) && volKm(x, y) < 0.3)) garde.push(x);
  }

  return garde.slice(0, limite).map((x): Adresse => {
    // Numéro tapé mais rue rendue sans lui : il est gardé, le point reste au milieu de la rue
    const garder = numero !== null && !x.numero && (!!x.lieuDit || (!x.lieu && !!x.voieId));
    const nom = garder ? `${voulu} ${x.nom}` : x.nom;
    const introuvable = garder || !!x.approche;
    return {
      id: `${x.id}|${x.nom}`, lat: x.lat, lng: x.lng, nom, detail: x.detail,
      adresse: `${nom} ${x.detail}`.trim(),
      numero: garder ? voulu : x.numero, lieu: garder ? false : x.lieu, introuvable, approche: x.approche || '',
      complement: complementDe(tapee),
      // Un résultat qui ne contient pas tous les mots tapés est signalé
      doute: introuvable || !!x.doute || couverture(cherches, `${x.nom} ${x.detail} ${x.ville}`) < 1,
      volKm: centre ? volKm(centre, x) : 0,
    };
  });
};
