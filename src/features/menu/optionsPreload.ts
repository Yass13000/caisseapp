// Préchargement en mémoire de tout ce qu'il faut pour ouvrir les options d'un produit.
//
// Sans ce cache, un clic sur un produit enchaînait ~6 allers-retours Supabase
// (variantes, options ?, catégorie, groupes, produits des groupes, sous-options)
// avant que la fenêtre s'affiche. Ici on charge tout le restaurant en une fois
// au démarrage de la caisse (et à chaque actualisation du menu), puis la caisse
// et la fenêtre d'options lisent la mémoire : l'ouverture est instantanée.
// Si le cache n'est pas (encore) prêt, les appelants retombent sur les requêtes réseau.

import { supabase } from '@/lib/supabaseClient';

export const OPTION_RULES_SELECT = `id, product_id, min_choices, max_choices, step_order, free_choices_count, is_menu, option_groups (id, name, allow_multiple, free_choices_count, is_menu, hide_if_solo, target_category_name, target_subcategory_id, product_overrides, excluded_product_ids, option_group_links ( sort_order, options ( id, name, price, image_url, is_available, description ) ))`;
export const SUB_GROUPS_SELECT = `id, name, min_choices, max_choices, free_choices_count, sort_order, option_id, product_id, import_product_id, is_menu, restaurant_id, sub_option_choices ( id, name, price, is_available, sort_order )`;

export interface OptionsSnapshot {
  restoId: string;
  loadedAt: number;
  products: any[];
  categories: any[];
  rulesByProduct: Map<string, any[]>;
  subGroupsByProduct: Map<string, any[]>;
  importSubGroups: any[];
  subGroupsByOption: Map<string, any[]>;
  ingredientsByProduct: Map<string, any[]>;
  variantsByProduct: Map<string, any[]>;
}

let snapshot: OptionsSnapshot | null = null;
let inFlight: { restoId: string; promise: Promise<void> } | null = null;

const CHUNK = 150;
const chunks = <T,>(arr: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += CHUNK) out.push(arr.slice(i, i + CHUNK));
  return out;
};

const groupBy = (rows: any[], key: (r: any) => any) => {
  const map = new Map<string, any[]>();
  rows.forEach(r => {
    const k = key(r);
    if (k === null || k === undefined) return;
    const ks = String(k);
    if (!map.has(ks)) map.set(ks, []);
    map.get(ks)!.push(r);
  });
  return map;
};

// Requête « IN » découpée en morceaux ; renvoie null si une partie échoue (cache alors abandonné)
const fetchIn = async (table: string, select: string, column: string, ids: (string | number)[], extra?: (q: any) => any) => {
  if (ids.length === 0) return [];
  const results = await Promise.all(chunks(ids).map(part => {
    let q = supabase.from(table).select(select).in(column, part);
    if (extra) q = extra(q);
    return q;
  }));
  if (results.some(r => r.error)) return null;
  return results.flatMap(r => r.data || []);
};

const loadSnapshot = async (restoId: string) => {
  const [prodRes, catRes, importRes] = await Promise.all([
    supabase.from('product').select('id, name, price, image, description, is_available, sort_order, category, subcategory_id').eq('restaurant_id', restoId),
    supabase.from('categories').select('id, name, is_menu, solo_discount_price, default_type').eq('restaurant_id', restoId),
    supabase.from('sub_option_groups').select(SUB_GROUPS_SELECT).eq('restaurant_id', restoId).not('import_product_id', 'is', null),
  ]);
  if (prodRes.error || catRes.error || importRes.error) return;

  const products = prodRes.data || [];
  const productIds = products.map((p: any) => p.id);

  const [rules, subGroups, ingredients, variants] = await Promise.all([
    fetchIn('product_option_groups', OPTION_RULES_SELECT, 'product_id', productIds),
    fetchIn('sub_option_groups', SUB_GROUPS_SELECT, 'product_id', productIds),
    fetchIn('product_ingredients', 'product_id, global_ingredients ( id, name, image_url, is_available )', 'product_id', productIds),
    fetchIn('product_variants', '*', 'product_id', productIds, q => q.eq('available', true)),
  ]);
  if (!rules || !subGroups || !ingredients || !variants) return;

  // Sous-options rattachées aux choix des groupes (options fixes + produits proposés comme option)
  const optionIds = new Set<string>();
  rules.forEach((r: any) => (r.option_groups?.option_group_links || []).forEach((l: any) => { if (l.options?.id != null) optionIds.add(String(l.options.id)); }));
  productIds.forEach((id: any) => optionIds.add(String(id)));
  const optionSubGroups = await fetchIn('sub_option_groups', SUB_GROUPS_SELECT, 'option_id', Array.from(optionIds));
  if (!optionSubGroups) return;

  snapshot = {
    restoId,
    loadedAt: Date.now(),
    products,
    categories: catRes.data || [],
    rulesByProduct: groupBy(rules, r => r.product_id),
    subGroupsByProduct: groupBy(subGroups, g => g.product_id),
    importSubGroups: importRes.data || [],
    subGroupsByOption: groupBy(optionSubGroups, g => g.option_id),
    ingredientsByProduct: groupBy(ingredients, i => i.product_id),
    variantsByProduct: groupBy(variants, v => v.product_id),
  };
};

/** Charge (ou recharge) en tâche de fond toutes les options du restaurant. */
export const preloadOptions = (restoId: string): Promise<void> => {
  if (!restoId || restoId === 'undefined' || restoId === 'null') return Promise.resolve();
  if (inFlight && inFlight.restoId === restoId) return inFlight.promise;
  const promise = loadSnapshot(restoId)
    .catch(e => console.warn('Préchargement des options impossible :', e))
    .finally(() => { if (inFlight?.promise === promise) inFlight = null; });
  inFlight = { restoId, promise };
  return promise;
};

/** Le cache du restaurant, ou null s'il n'est pas prêt (l'appelant passe alors par le réseau). */
export const getOptionsSnapshot = (restoId: string | null | undefined): OptionsSnapshot | null => {
  if (!snapshot || !restoId || String(snapshot.restoId) !== String(restoId)) return null;
  return snapshot;
};

const byKey = (map: Map<string, any[]>, id: any) => map.get(String(id)) || [];

export const snapshotVariants = (snap: OptionsSnapshot, productId: any) =>
  [...byKey(snap.variantsByProduct, productId)].sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));

export const snapshotHasCustomization = (snap: OptionsSnapshot, productId: any) =>
  byKey(snap.rulesByProduct, productId).length > 0 ||
  byKey(snap.subGroupsByProduct, productId).length > 0 ||
  byKey(snap.ingredientsByProduct, productId).length > 0;

export const snapshotRules = (snap: OptionsSnapshot, productId: any) =>
  [...byKey(snap.rulesByProduct, productId)].sort((a, b) => (a.step_order ?? 0) - (b.step_order ?? 0));

export const snapshotProductSubGroups = (snap: OptionsSnapshot, productId: any) => {
  const own = byKey(snap.subGroupsByProduct, productId);
  const ownIds = new Set(own.map(g => String(g.id)));
  return [...own, ...snap.importSubGroups.filter(g => !ownIds.has(String(g.id)))];
};

export const snapshotIngredients = (snap: OptionsSnapshot, productId: any) => byKey(snap.ingredientsByProduct, productId);

export const snapshotOptionSubGroups = (snap: OptionsSnapshot, optionIds: string[]) => {
  const seen = new Set<string>();
  const out: any[] = [];
  optionIds.forEach(id => byKey(snap.subGroupsByOption, id).forEach(g => {
    if (seen.has(String(g.id))) return;
    seen.add(String(g.id));
    out.push(g);
  }));
  return out;
};

/** Même résultat que la requête catégorie de la fenêtre d'options (par id, sinon par nom). */
export const snapshotCategory = (snap: OptionsSnapshot, catId: any, catName: any) => {
  if (catId) {
    const byId = snap.categories.find(c => String(c.id) === String(catId));
    if (byId) return byId;
  }
  if (catName) {
    const n = String(catName).trim().toLowerCase();
    return snap.categories.find(c => String(c.name || '').toLowerCase() === n) || null;
  }
  return null;
};

/** Produits proposés par un groupe (sous-catégorie ou catégorie cible), triés comme la requête réseau. */
export const snapshotGroupProducts = (snap: OptionsSnapshot, targetSubcatId: any, targetCatName: any) => {
  let list: any[] = [];
  if (targetSubcatId) {
    list = snap.products.filter(p => String(p.subcategory_id) === String(targetSubcatId));
  } else if (targetCatName) {
    const n = String(targetCatName).trim().toLowerCase();
    list = snap.products.filter(p => String(p.category || '').toLowerCase() === n);
  }
  return list
    .filter(p => p.is_available === true)
    .sort((a, b) => {
      const sa = a.sort_order, sb = b.sort_order;
      if (sa == null && sb != null) return 1;
      if (sb == null && sa != null) return -1;
      if (sa != null && sb != null && sa !== sb) return sa - sb;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
};
