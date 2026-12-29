// Lancé avant chaque construction (npm run build) : une erreur ici empêche la mise en ligne.
// Règle de la base : une modification filtrée par .or(...) qui rend des lignes (.select) doit rendre
// aussi les colonnes du filtre, sinon elle est refusée (400, « column orders.status does not exist »)
// et la commande ne s'enregistre pas.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const racine = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODIFICATIONS = new Set(['update', 'delete', 'upsert']);
const COLONNE = /(?:^|[(,])\s*([a-z_][a-z0-9_]*)\.(?:not\.)?(?:eq|neq|is|gte?|lte?|in|i?like|cs|cd)\./gi;

/** Texte d'un argument ; les ${...} d'un modèle deviennent « x ». null : pas lisible ici. */
const texte = (n, constantes) => {
  if (!n) return '';
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => 'x' + s.literal.text).join('');
  if (ts.isIdentifier(n) && constantes.has(n.text)) return constantes.get(n.text);
  return null;
};

export const controler = (nom, source) => {
  const f = ts.createSourceFile(nom, source, ts.ScriptTarget.Latest, true, nom.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const constantes = new Map();
  const erreurs = [];
  const visiter = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const t = texte(n.initializer, constantes);
      if (t !== null) constantes.set(n.name.text, t);
    }
    // Sommet d'une chaîne a.b().c().d()
    const haut = ts.isCallExpression(n) && !(ts.isPropertyAccessExpression(n.parent) && ts.isCallExpression(n.parent.parent));
    if (haut) {
      const appels = [];
      for (let c = n; ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression); c = c.expression.expression) {
        appels.unshift({ nom: c.expression.name.text, arg: c.arguments[0] });
      }
      const i = appels.findIndex((a) => MODIFICATIONS.has(a.nom));
      const suite = i >= 0 ? appels.slice(i + 1) : [];
      const ou = suite.filter((a) => a.nom === 'or');
      const rendu = suite.find((a) => a.nom === 'select');
      if (ou.length && rendu) {
        const ligne = f.getLineAndCharacterOfPosition(n.getStart()).line + 1;
        const colonnes = rendu.arg ? texte(rendu.arg, constantes) : '*';
        const filtres = ou.map((a) => texte(a.arg, constantes));
        if (colonnes === null || filtres.includes(null)) erreurs.push(`${nom}:${ligne} filtre ou colonnes illisibles : les écrire en clair`);
        else {
          const rendues = new Set(colonnes.split(',').map((c) => c.trim()));
          const manquent = [...new Set(filtres.flatMap((t) => [...t.matchAll(COLONNE)].map((m) => m[1])))].filter((c) => !rendues.has(c));
          if (manquent.length && !rendues.has('*')) erreurs.push(`${nom}:${ligne} ajouter au .select() : ${manquent.join(', ')}`);
        }
      }
    }
    ts.forEachChild(n, visiter);
  };
  visiter(f);
  return erreurs;
};

// Le contrôle se contrôle : la faute du 29/12 doit être vue, sa correction acceptée
const faute = "supabase.from('orders').update(p).eq('id', 1).or('status.is.null,status.neq.Annulée').select('id')";
if (controler('faute.ts', faute).length !== 1 || controler('juste.ts', faute.replace("'id')", "'id, status')")).length) {
  console.error('verif-envois : le contrôle ne marche plus'); process.exit(1);
}

const fichiers = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? fichiers(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []);
const erreurs = fichiers(join(racine, 'src')).flatMap((p) => controler(relative(racine, p), readFileSync(p, 'utf8')));
if (erreurs.length) { console.error(`Envois refusés par la base :\n${erreurs.join('\n')}`); process.exit(1); }
console.log('Envois : OK');
