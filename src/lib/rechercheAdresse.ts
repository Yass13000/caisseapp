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

const lire = (q: string) => {
  const m = q.match(/^\s*(\d{1,4})\s*(bis|ter|quater)?\b[\s,]*/i) || q.match(/[\s,]+(\d{1,4})\s*(bis|ter|quater)?\s*$/i);
  if (!m) return { numero: null as number | null, suffixe: '', reste: q.trim() };
  return { numero: Number(m[1]) as number | null, suffixe: (m[2] || '').toLowerCase(), reste: q.replace(m[0], ' ').trim() };
};

// Deux mots sont les mêmes au début près (frappe en cours) ou à une lettre près (faute)
const memeMot = (tape: string, lu: string) => {
  if (lu.startsWith(tape)) return true;
  if (tape.length < 4 || Math.abs(tape.length - lu.length) > 1) return false;
  let i = 0;
  while (i < tape.length && tape[i] === lu[i]) i++;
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
  return (d.features || []).map((f: any): Candidat => {
    const o = f.properties;
    return {
      id: String(o.id), nom: o.name, detail: `${o.postcode || ''} ${o.city || ''}`.trim(), ville: o.city || '', cp: o.postcode || '',
      rue: o.type === 'housenumber' ? o.street || o.name : o.name, numero: o.housenumber || '',
      voieId: o.type === 'street' || o.type === 'housenumber' ? String(o.id).split('_').slice(0, 2).join('_') : '',
      lieu: o.type === 'locality',
      lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
    };
  });
};

// Lieux (gares, hôpitaux, écoles, résidences)
const lieux = async (q: string, centre: Point): Promise<Candidat[]> => {
  const p = new URLSearchParams({ q, limit: '8', index: 'poi', lat: String(centre.lat), lon: String(centre.lng) });
  const d = await json(`${IGN}/geocodage/search?${p}`);
  return (d.features || []).map((f: any, i: number): Candidat => {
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
  const p = new URLSearchParams({ text: tapes.join(' '), type: 'StreetAddress', maximumResponses: '15' });
  if (departement) p.set('terr', departement);
  const reponses = await Promise.allSettled([
    // Complétion de l'IGN : tolère une lettre oubliée
    json(`${IGN}/geocodage/completion?${p}`).then((d) => (d.results || [])
      .filter((r: any) => norm(r.city) === norm(ville))
      .map((r: any) => ({ nom: String(r.street || ''), lat: Number(r.y), lng: Number(r.x) }))),
    // Rues de la ville qui commencent comme le mot tapé
    ...[4, 3].map((n) => adresses(long.slice(0, n), centre, { city: ville, type: 'street', limit: '50' })),
  ]);
  const proches = reponses.flatMap((r) => (r.status === 'fulfilled' ? (r.value as { nom: string; lat: number; lng: number }[]) : []))
    .map((x) => ({ ...x, ecart: ecartNom(cles, x.nom) }))
    .filter((x) => x.ecart !== null)
    .sort((a, b) => a.ecart! - b.ecart! || volKm(centre, a) - volKm(centre, b));
  return proches[0]?.nom || null;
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

export const chercherAdresses = async (q: string, options: OptionsRecherche = {}, corriger = true): Promise<Adresse[]> => {
  const { centre = null, rayonKm = null, limite = 6 } = options;
  if (q.trim().length < 3) return [];
  const { ville, departement } = centre ? await villeDe(centre) : { ville: '', departement: '' };
  const saisie = lire(q), cherches = mots(saisie.reste), numero = saisie.numero;
  const dansLaVille = ville ? { city: ville } : null;

  // Une grande rue est partagée entre plusieurs codes postaux : on la cherche aussi sans celui écrit,
  // sinon un mauvais arrondissement place le numéro au mauvais bout de la rue
  const sansCp = (texte: string) => texte.replace(/\b\d{5}\b/g, ' ').replace(/\s+/g, ' ').trim();
  const demandes: Promise<Candidat[]>[] = [adresses(q, centre)];
  if (dansLaVille) demandes.push(adresses(q, centre, dansLaVille));
  if (numero !== null && sansCp(q) !== q.trim()) demandes.push(adresses(sansCp(q), centre, dansLaVille || {}));
  if (dansLaVille && numero !== null && sansCp(saisie.reste).length >= 3) demandes.push(adresses(sansCp(saisie.reste), centre, { ...dansLaVille, type: 'street' }));
  if (centre) demandes.push(lieux(q, centre));
  const reponses = await Promise.allSettled(demandes);
  if (reponses.every((r) => r.status === 'rejected')) throw new Error('Recherche d’adresse indisponible');

  const rayon = rayonKm && rayonKm > 0 ? rayonKm : RAYON_PAR_DEFAUT_KM;
  let tout = reponses.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .filter((x) => x.nom && (!centre || volKm(centre, x) <= rayon));

  const voulu = `${numero}${saisie.suffixe}`;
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
      const corriges = await chercherAdresses(`${porte}${rueVoisine} ${ville}`, options, false);
      // Signalés « à vérifier » : ce n'est pas exactement ce qui a été tapé
      if (corriges.length) return corriges.map((x) => ({ ...x, doute: true }));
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
    const garder = numero !== null && !x.lieu && !x.numero && !!x.voieId;
    const nom = garder ? `${voulu} ${x.nom}` : x.nom;
    const introuvable = garder || !!x.approche;
    return {
      id: `${x.id}|${x.nom}`, lat: x.lat, lng: x.lng, nom, detail: x.detail,
      adresse: `${nom} ${x.detail}`.trim(),
      numero: garder ? voulu : x.numero, lieu: x.lieu, introuvable, approche: x.approche || '',
      // Un résultat qui ne contient pas tous les mots tapés est signalé
      doute: introuvable || !!x.doute || couverture(cherches, `${x.nom} ${x.detail} ${x.ville}`) < 1,
      volKm: centre ? volKm(centre, x) : 0,
    };
  });
};
