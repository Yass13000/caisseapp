// Essais du calcul des prix (src/lib/prix.ts) : npm run verif:prix
// Aucun accès à Internet ni à la base. Même script dans la borne, la caisse et l'appli client.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as p from '../src/lib/prix';

const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let faux = 0, justes = 0;
const egal = (quoi: string, recu: unknown, attendu: unknown) => {
  if (JSON.stringify(recu) === JSON.stringify(attendu)) { justes++; return; }
  faux++;
  console.log(`  ✗ ${quoi} : ${JSON.stringify(recu)} au lieu de ${JSON.stringify(attendu)}`);
};

// 1. Le fichier est bien le même partout. Après un changement voulu : recopier prix.ts et ce script
//    dans les trois dépôts, puis mettre ici la nouvelle empreinte.
const EMPREINTE = '8adff045711aa05a';
for (const f of ['src/lib/prix.ts', 'api/_lib/prix.ts']) {
  const chemin = path.join(racine, f);
  if (!fs.existsSync(chemin)) continue;
  egal(`${f} est le fichier commun`, createHash('sha256').update(fs.readFileSync(chemin)).digest('hex').slice(0, 16), EMPREINTE);
}

// 2. Lecture
egal('virgule', p.lirePrix('7,50'), 7.5);
egal('avec le signe', p.lirePrix(' 7,50 € '), 7.5);
egal('vide', p.lirePrix(''), null);
egal('absent', p.lirePrix(null), null);
egal('illisible', p.lirePrix('abc'), null);
egal('0 est un prix', p.premierPrix(undefined, 0, 5), 0);

// 3. Menu ou seul
const formule = (prix: unknown, type: unknown, ecart: unknown, seul: boolean, avecMenu = true) => p.prixFormule({ prix, type, ecart, seul, avecMenu });
egal('carte menu, pris en menu', formule(9.9, 'menu', 2, false), 9.9);
egal('carte menu, pris seul', formule(9.9, 'menu', 2, true), 7.9);
egal('carte seul, pris seul', formule(6, 'solo', 2.5, true), 6);
egal('carte seul, pris en menu', formule(6, 'seul', 2.5, false), 8.5);
egal('écart à 0 : même prix', [formule(5.5, 'menu', 0, true), formule(5.5, 'solo', 0, false)], [5.5, 5.5]);
egal('écart absent', formule(9.9, 'menu', null, true), 7.9);
egal('écart en texte', formule('9,90', 'menu', '1,50', true), 8.4);
egal('jamais négatif', formule(1, 'menu', 2, true), 0);
egal('catégorie sans menu', [formule(6.9, 'menu', 1.5, true, false), formule(6.9, 'solo', 1.5, false, false)], [6.9, 6.9]);

const cat = { price: 9, is_menu: true, default_type: 'menu', solo_discount_price: 2 };
egal('taille sans formule choisie', p.prixTailleChoisie({ price: 12 }, cat), 12);
egal('taille, menu puis seul', [p.prixTailleChoisie({ price: 12 }, { ...cat, isSolo: false }), p.prixTailleChoisie({ price: 12 }, { ...cat, isSolo: true })], [12, 10]);
egal('taille sans prix propre', [p.prixTailleChoisie({ price: null }, cat), p.prixTailleChoisie({ price: 0, price_supplement: 0 }, cat)], [9, 9]);

// 4. Choix offerts
egal('le moins cher est offert', p.prixApresOfferts([2, 0.5, 1], 1), [2, 0, 1]);
egal('un choix gratuit ne consomme pas l’offert', p.prixApresOfferts([0, 1, 2], 1), [0, 0, 2]);
egal('plus d’offerts que de choix', p.totalEtape([1, 2], 5), 0);
egal('deux choix pareils', p.prixApresOfferts([0.5, 0.5], 1), [0, 0.5]);
egal('réglage du produit', p.choixOfferts(1, 2), 1);
egal('sinon celui du groupe', [p.choixOfferts(0, 2), p.choixOfferts(null, 2), p.choixOfferts('', null)], [2, 2, 0]);
egal('produit en option', [p.prixProduitEnOption({ price: 0 }, { price: 3 }), p.prixProduitEnOption(1.5, { price: 3 }), p.prixProduitEnOption({ full_image: true }, { price: 3 }), p.prixProduitEnOption(undefined, { price: 3 })], [0, 1.5, 3, 3]);

// 5. Lignes et panier
const groupe = (...prix: number[]) => [{ groupName: 'Option', options: prix.map((price) => ({ name: 'x', price })) }];
egal('base + options', p.totalLigne({ product: { price: 10, base_price: 10 }, selectedSubOptions: groupe(1, 0.5), quantity: 2 }), 23);
egal('options à plat', p.totalLigne({ product: { price: 10 }, options: [{ price: 1 }, { price: 0.5 }] }), 11.5);
egal('options par étape', p.totalLigne({ product: { price: 10 }, selections: { 1: [{ price: 1 }], 2: [{ price: 0.5 }] } }), 11.5);
egal('jamais comptées deux fois', p.totalLigne({ product: { price: 10 }, selectedSubOptions: groupe(1), options: groupe(1), flatOptions: groupe(1) }), 11);
egal('option offerte', p.prixOption({ price: 2, effective_price: 0 }), 0);
egal('option en double exemplaire', p.prixDesOptions({ options: [{ price: 0.5, qty: 2 }] }), 1);
egal('récompense : seul le supplément est dû', p.totalLigne({ isReward: true, product: { price: 9 }, selectedSubOptions: groupe(1.5) }), 1.5);
egal('récompense notée sur le produit', p.totalLigne({ product: { price: 9, isReward: true }, quantity: 3 }), 0);
egal('ligne enregistrée : prix hors options', p.totalLigne({ price: 11, base_price: 10, product: { price: 11, base_price: 10 }, options: [{ price: 1 }], quantity: 1 }), 11);
egal('centimes', p.totalPanier([{ product: { price: 5.1 }, quantity: 3 }, { product: { price: 0.1 } }, { product: { price: 0.2 } }]), 15.6);
egal('panier vide', p.totalPanier([]), 0);

// Commandes enregistrées par la borne, l'appli, la caisse et leurs anciennes versions
const opt1 = [{ name: 'x', price: 1 }];
egal('ligne borne ou appli', p.prixDeBaseEnregistre({ price: 11, unit_price: 11, base_price: 10, product: { price: 11, base_price: 10 }, options: opt1 }), 10);
egal('ligne borne sans base sur la ligne', p.prixDeBaseEnregistre({ price: 11, product: { price: 11, base_price: 10 }, options: opt1 }), 10);
egal('ligne caisse', p.prixDeBaseEnregistre({ product: { price: 10 }, options: opt1 }), 10);
egal('ancienne ligne sans base', p.prixDeBaseEnregistre({ price: 11, options: opt1 }), 10);
egal('ancienne ligne, deux prix', p.prixDeBaseEnregistre({ price: 10, unit_price: 11, options: opt1 }), 10);
egal('total payé gardé', p.totalLigneEnregistree({ total_price: 22, price: 11, base_price: 10, quantity: 2, options: opt1 }), 22);
egal('total recalculé', p.totalLigneEnregistree({ price: 11, base_price: 10, quantity: 2, options: opt1 }), 22);
egal('récompense enregistrée avec supplément', p.totalLigneEnregistree({ isReward: true, price: 1, product: { price: 1, base_price: 9 }, options: opt1 }), 1);

// 6. TVA et points
for (let c = 1; c <= 30000; c += 7) {
  const t = p.detailTva(c / 100, c % 2 ? 10 : 5.5);
  if (Math.round(t.ht * 100) + Math.round(t.vat * 100) !== c) { egal(`TVA de ${c / 100}`, [t.ht, t.vat], 'somme juste'); break; }
}
egal('TVA 10 %', p.detailTva(11, 10), { ttc: 11, ht: 10, vat: 1, vatRate: 10 });
egal('points', [p.pointsGagnes(2.2 + 4.3, 10), p.pointsGagnes(0.1 + 0.2, 10)], [65, 3]);

// 7. Ligne déjà vendue que l'on modifie, réduction gardée
const carte = { prix: 9.9, avecMenu: true, type: 'menu', ecart: 2.5 };
egal('modifiée sans changer de formule : prix vendu gardé', p.prixFormuleModifiee({ ...carte, vendu: 8, etaitSeul: false, seul: false }), 8);
egal('menu vendu 8 € passé en seul', p.prixFormuleModifiee({ ...carte, vendu: 8, etaitSeul: false, seul: true }), 5.5);
egal('aller-retour menu / seul', p.prixFormuleModifiee({ ...carte, vendu: 7.4, etaitSeul: true, seul: false }), 9.9);
egal('écart plus grand que le prix', p.prixFormuleModifiee({ ...carte, prix: 2, vendu: 0, etaitSeul: true, seul: false }), 2);
egal('catégorie sans menu', p.prixFormuleModifiee({ ...carte, avecMenu: false, vendu: 6, etaitSeul: false, seul: true }), 6);
const vendus = [{ cle: 'a', prix: 0 }, { cle: 'b', prix: 1.5 }];
egal('étape inchangée : prix payés gardés', p.prixEtapeModifiee([{ cle: 'b', prix: 1.7 }, { cle: 'a', prix: 1.1 }], 0, vendus), [1.5, 0]);
egal('choix ajouté : seul le nouveau au prix du jour', p.prixEtapeModifiee([{ cle: 'a', prix: 1.1 }, { cle: 'b', prix: 1.7 }, { cle: 'c', prix: 2 }], 0, vendus), [0, 1.5, 2]);
egal('choix retiré', p.prixEtapeModifiee([{ cle: 'b', prix: 1.7 }], 0, vendus), [1.5]);
egal('avec choix offert, étape modifiée recomptée', p.prixEtapeModifiee([{ cle: 'b', prix: 1.7 }], 1, vendus), [0]);
egal('deux fois le même choix', p.prixEtapeModifiee([{ cle: 'b', prix: 2 }, { cle: 'b', prix: 2 }], 0, vendus), [1.5, 2]);
egal('nouvelle ligne : règle normale', p.prixEtapeModifiee([{ cle: 'a', prix: 1.1 }, { cle: 'b', prix: 1.7 }], 1), [0, 1.7]);
egal('réduction notée ou non', p.reductionEnregistree({ total: 18, lignes: 20, frais: 0 }), 200);
egal('réduction avec livraison', p.reductionEnregistree({ total: 20.5, lignes: 20, frais: 2.5 }), 200);
egal('sans réduction', p.reductionEnregistree({ total: 22.5, lignes: 20, frais: 2.5 }), 0);
egal('tout offert', p.reductionEnregistree({ total: 0, lignes: 20, frais: 0 }), 2000);
egal('total plus haut que les lignes : ne pas recalculer', p.reductionEnregistree({ total: 25, lignes: 20, frais: 0 }), null);

console.log(faux ? `❌ ${faux} erreur(s), ${justes} essais justes` : `✅ Prix : ${justes} essais justes`);
process.exit(faux ? 1 : 0);
