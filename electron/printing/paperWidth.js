// @ts-nocheck
// Largeur du papier déduite du matériel : nom de l'imprimante, pilote Windows, modèle USB / réseau.
// Partagé entre la caisse Windows (Electron) et l'APK Android. Plus aucun réglage à faire :
// chaque imprimante a sa propre largeur (ex. ticket client 80 mm, cuisine 58 mm).

// Indices d'un rouleau 58 mm (testés en premier : « TM-T20II 58mm » est une 58)
const HINT_58 = /(^|[^0-9])5[78]\s*(mm)?([^0-9]|$)|pos-?5[78]|xp-?5[78]|zj-?5[78]|gp-?5[78]|5890|2\s*(in|inch|pouces?|")([^a-z]|$)/i;
// Indices d'un rouleau 80 mm (modèles courants de caisse)
const HINT_80 = /(^|[^0-9])(80|72|76)\s*(mm)?([^0-9]|$)|tm-?[a-z]?\d{2}|tsp\s?\d|pos-?80|xp-?[nq]?\d{3}|zj-?80|8030|8330|80\d0|3\s*(in|inch|pouces?|")([^a-z]|$)|epson|star\b|bixolon|citizen|sewoo|rongta|hprt|munbyn|metapace|aures|posiflex|partner/i;

/** '58', '80' ou null si le matériel ne permet pas de le savoir */
export function detectPaperWidthMm(...texts) {
  const t = texts
    .filter((x) => x !== null && x !== undefined && String(x).trim() !== '')
    .map(String)
    .join(' ')
    // Adresses IP et ports : jamais des largeurs (« 192.168.1.58 », « :9100 »)
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, ' ')
    .replace(/:\d{2,5}\b/g, ' ');
  if (!t.trim()) return null;
  if (HINT_58.test(t)) return '58';
  if (HINT_80.test(t)) return '80';
  return null;
}

/**
 * Largeur à utiliser : celle du matériel ; sinon l'ancien réglage enregistré (caisses déjà réglées
 * à la main) ; sinon 80 mm, le format de caisse le plus courant.
 */
export function resolvePaperWidthMm(texts = [], storedWidth) {
  const detected = detectPaperWidthMm(...texts);
  if (detected) return detected;
  const stored = Number(storedWidth);
  if (stored > 0) return stored <= 60 ? '58' : '80';
  return '80';
}

/** Textes qui décrivent une imprimante Windows (objet de getPrintersAsync) */
export function windowsPrinterTexts(p) {
  if (!p) return [];
  const o = p.options || {};
  return [p.name, p.displayName, p.description, o['printer-make-and-model'], o.system_driverinfo];
}
