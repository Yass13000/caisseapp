// @ts-nocheck
import { nomDuMagasin } from '@/lib/magasin';
import { supabase } from '@/lib/supabaseClient';
import { ORDER_TYPE_ID } from './orderTypes';
import { resolveBaseUnitPrice, savedLineTotal } from './loadedOrderPricing';
import { arrondi, prixOption, quantiteOption, somme } from './prix';

export interface FormattedOptionItem {
  id?: string | number;
  name: string;
  name_kds?: string;
  price: number;
  qty: number;
  isSans: boolean;
  kdsSortOrder?: number;
}

export interface FormattedOptionGroup {
  groupName: string;
  originalGroupName?: string;
  kdsSortOrder?: number;
  items: FormattedOptionItem[];
}

export interface GroupMeta {
  id: string | number;
  name: string;
  hide_if_solo?: boolean;
  show_on_kds?: boolean;
  sort_kds?: number;
  is_menu?: boolean;
}

const safeParseJSON = (data: unknown): Record<string, unknown> => {
  if (typeof data === 'object' && data !== null) return data as Record<string, unknown>;
  if (typeof data === 'string') {
    try {
      return JSON.parse(data);
    } catch {
      return {};
    }
  }
  return {};
};

/**
 * Commentaire prêt pour l'impression : l'imprimante (HTML) fusionne les retours à la ligne,
 * on les remplace donc par un séparateur visible.
 */
export const flattenTicketComment = (value: unknown): string =>
  String(value ?? '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .join(' / ');

const safeParseFloat = (val: unknown): number => {
  const num = parseFloat(String(val ?? 0));
  return isNaN(num) ? 0 : num;
};

/**
 * 🟢 DÉTECTION DU MODE SOLO D'UN ARTICLE
 */
export const checkIsSolo = (item: any): boolean => {
  if (!item) return false;

  const rawName = item.name || item.product?.name || '';

  if (/^menu\s+/i.test(rawName)) return false;

  if (item.isSolo === false || item.is_solo === false) return false;
  if (item.optionsPayload?.isSolo === false || item.rawSelections?.isSolo === false) return false;
  if (item.product?.isSolo === false || item.product?.is_solo === false) return false;

  if (item.isSolo === true || item.is_solo === true) return true;
  if (item.optionsPayload?.isSolo === true || item.rawSelections?.isSolo === true) return true;
  if (item.product?.isSolo === true || item.product?.is_solo === true) return true;

  return /\bseul\b/i.test(rawName);
};

/**
 * 🟢 FORMATTAGE DU NOM DE PRODUIT AVEC MENTION "SEUL" SI APPLICABLE
 */
export const formatProductName = (name: string, isSolo: boolean): string => {
  if (!name) return '';

  if (!isSolo) {
    return name.replace(/\s+seul\b/i, '').trim();
  }

  const cleanName = name
    .replace(/^menu\s+/i, '')
    .replace(/\s+seul\b/i, '')
    .trim();

  return `${cleanName} Seul`;
};

/**
 * 🟢 1. MAPPING DYNAMIQUE DEPUIS SUPABASE (GROUPE + VRAI NAME_KDS DIRECT DE LA BDD)
 */
// Cache du mapping (mêmes options → même résultat, même objet) : évite de relancer jusqu'à
// 6 requêtes à chaque ajout au ticket, et de redessiner la caisse pour un résultat identique.
const MAPPING_TTL_MS = 5 * 60 * 1000;
const mappingCache = new Map<string, { at: number; value?: Record<string, any>; pending?: Promise<Record<string, any>> }>();

export const fetchOptionGroupMapping = async (
  items: any[], 
  activeRestoId?: string
): Promise<Record<string, any>> => {
  if (!items || items.length === 0) return {};

  const optionIds = new Set<string>();
  const explicitGroupIds = new Set<string>();
  const dynamicProductIds = new Set<string>();

  const collectIds = (arr: any) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((o: any) => {
      if (!o) return;
      if (o.options && Array.isArray(o.options)) {
        collectIds(o.options);
      } else {
        if (o.option_group_id) explicitGroupIds.add(String(o.option_group_id).replace(/^sub_/, ''));
        if (o.group_id) explicitGroupIds.add(String(o.group_id).replace(/^sub_/, ''));

        if (o.id) {
          const strId = String(o.id);
          if (strId.startsWith('dyn_')) {
            dynamicProductIds.add(strId.replace('dyn_', ''));
          } else if (o.is_dynamic || o.original_product_id) {
            dynamicProductIds.add(String(o.original_product_id || o.id));
          } else if (!isNaN(Number(strId))) {
            optionIds.add(strId);
          }
        }
      }
    });
  };

  items.forEach(item => {
    if (!item) return;
    collectIds(item.selectedSubOptions);
    collectIds(item.options);
    collectIds(item.flatOptions);
    collectIds(item.directSubOptions);

    if (typeof item.selections === 'object' && item.selections !== null) {
      Object.values(item.selections).forEach(val => {
        if (Array.isArray(val)) collectIds(val);
      });
    }
  });

  const cacheKey = [
    activeRestoId || '',
    [...optionIds].sort().join(','),
    [...explicitGroupIds].sort().join(','),
    [...dynamicProductIds].sort().join(','),
  ].join('|');
  const cached = mappingCache.get(cacheKey);
  if (cached && Date.now() - cached.at < MAPPING_TTL_MS) {
    if (cached.value) return cached.value;
    if (cached.pending) return cached.pending;
  }
  const pending = buildOptionGroupMapping(optionIds, explicitGroupIds, dynamicProductIds, activeRestoId)
    .then(({ mapping, failed }) => {
      if (failed) mappingCache.delete(cacheKey);
      else mappingCache.set(cacheKey, { at: Date.now(), value: mapping });
      if (mappingCache.size > 200) mappingCache.delete(mappingCache.keys().next().value as string);
      return mapping;
    });
  mappingCache.set(cacheKey, { at: Date.now(), pending });
  return pending;
};

const buildOptionGroupMapping = async (
  optionIds: Set<string>,
  explicitGroupIds: Set<string>,
  dynamicProductIds: Set<string>,
  activeRestoId?: string
): Promise<{ mapping: Record<string, any>; failed: boolean }> => {
  const mapping: Record<string, any> = {};
  let failed = false;

  try {
    const cleanOptionIds = Array.from(optionIds).filter(id => id && !isNaN(Number(id)));

    // 🟢 RÉCUPÉRATION DU VRAI NAME_KDS DIRECTEMENT DANS LA TABLE OPTIONS DE SUPABASE
    if (cleanOptionIds.length > 0) {
      const { data: dbOptions, error: err_dbOptions } = await supabase
        .from('options')
        .select('id, name, name_kds')
        .in('id', cleanOptionIds);

      if (err_dbOptions) failed = true;
      if (dbOptions) {
        dbOptions.forEach(opt => {
          if (opt.name_kds && String(opt.name_kds).trim() !== '') {
            mapping[`opt_kds_${opt.id}`] = String(opt.name_kds).trim();
          }
        });
      }
    }

    // A. Récupération par ID de groupe explicite
    if (explicitGroupIds.size > 0) {
      const { data: groupData, error: err_groupData } = await supabase
        .from('option_groups')
        .select('id, name, hide_if_solo, show_on_kds, sort_kds, is_menu')
        .in('id', Array.from(explicitGroupIds));

      if (err_groupData) failed = true;
      if (groupData) {
        groupData.forEach((grp: any) => {
          const meta: GroupMeta = {
            id: grp.id,
            name: grp.name,
            hide_if_solo: grp.hide_if_solo === true,
            show_on_kds: grp.show_on_kds !== false,
            sort_kds: Number(grp.sort_kds || 0),
            is_menu: grp.is_menu === true
          };
          mapping[`grp_${grp.id}`] = grp.name;
          mapping[`_meta_grp_${grp.id}`] = meta;
          mapping[`_meta_${grp.id}`] = meta;
          if (grp.name) {
            mapping[`_meta_name_${String(grp.name).trim().toUpperCase()}`] = meta;
          }
        });
      }
    }

    // B. Récupération via option_group_links
    if (cleanOptionIds.length > 0) {
      const { data: linksData, error: err_linksData } = await supabase
        .from('option_group_links')
        .select('option_id, group_id')
        .in('option_id', cleanOptionIds);

      if (err_linksData) failed = true;
      if (linksData && linksData.length > 0) {
        const groupIds = Array.from(new Set(linksData.map(l => l.group_id).filter(Boolean)));
        
        if (groupIds.length > 0) {
          const { data: groupsData, error: err_groupsData } = await supabase
            .from('option_groups')
            .select('id, name, hide_if_solo, show_on_kds, sort_kds, is_menu')
            .in('id', groupIds);

          if (err_groupsData) failed = true;
          if (groupsData) {
            const groupMetaMap: Record<string | number, GroupMeta> = {};
            groupsData.forEach(g => {
              if (g.id && g.name) {
                const meta: GroupMeta = {
                  id: g.id,
                  name: g.name,
                  hide_if_solo: g.hide_if_solo === true,
                  show_on_kds: g.show_on_kds !== false,
                  sort_kds: Number(g.sort_kds || 0),
                  is_menu: g.is_menu === true
                };
                groupMetaMap[g.id] = meta;
                mapping[`_meta_grp_${g.id}`] = meta;
                mapping[`_meta_${g.id}`] = meta;
                mapping[`_meta_name_${String(g.name).trim().toUpperCase()}`] = meta;
              }
            });

            linksData.forEach(link => {
              if (link.option_id && link.group_id && groupMetaMap[link.group_id]) {
                const strOptId = String(link.option_id);
                const meta = groupMetaMap[link.group_id];
                mapping[strOptId] = meta.name;
                mapping[`_meta_${strOptId}`] = meta;
                mapping[`_meta_grp_${link.group_id}`] = meta;
              }
            });
          }
        }
      }
    }

    // C. Options dynamiques (boissons, accompagnements...)
    if (dynamicProductIds.size > 0) {
      const dynProductArray = Array.from(dynamicProductIds);

      const { data: dynProductsData, error: err_dynProductsData } = await supabase
        .from('product')
        .select('id, category, subcategory_id, name_kds')
        .in('id', dynProductArray);

      const dynProdCategoryMap: Record<string, { category?: string; subcategory_id?: number }> = {};
      if (err_dynProductsData) failed = true;
      if (dynProductsData) {
        dynProductsData.forEach(p => {
          if (p.id) {
            if (p.name_kds) {
              mapping[`opt_kds_${p.id}`] = String(p.name_kds).trim();
              mapping[`opt_kds_dyn_${p.id}`] = String(p.name_kds).trim();
            }
            dynProdCategoryMap[String(p.id)] = {
              category: p.category ? String(p.category).trim().toLowerCase() : undefined,
              subcategory_id: p.subcategory_id
            };
          }
        });
      }

      let dynQuery = supabase
        .from('option_groups')
        .select('id, name, hide_if_solo, show_on_kds, sort_kds, is_menu, product_overrides, target_category_name, target_subcategory_id');

      if (activeRestoId) {
        dynQuery = dynQuery.or(`restaurant_id.eq.${activeRestoId},restaurant_id.is.null`);
      }

      const { data: dynGroups, error: err_dynGroups } = await dynQuery;

      if (err_dynGroups) failed = true;
      if (dynGroups) {
        dynGroups.forEach((grp: any) => {
          const groupMeta: GroupMeta = {
            id: grp.id,
            name: grp.name,
            hide_if_solo: grp.hide_if_solo === true,
            show_on_kds: grp.show_on_kds !== false,
            sort_kds: Number(grp.sort_kds || 0),
            is_menu: grp.is_menu === true
          };

          mapping[`grp_${grp.id}`] = grp.name;
          mapping[`_meta_grp_${grp.id}`] = groupMeta;
          if (grp.name) {
            mapping[`_meta_name_${String(grp.name).trim().toUpperCase()}`] = groupMeta;
          }

          const overrides = safeParseJSON(grp.product_overrides);
          const targetCat = grp.target_category_name ? String(grp.target_category_name).trim().toLowerCase() : null;

          dynProductArray.forEach(prodId => {
            const prodInfo = dynProdCategoryMap[prodId];
            
            const hasOverride = overrides[prodId] || overrides[String(prodId)];
            const hasCategoryMatch = targetCat && prodInfo?.category && prodInfo.category === targetCat;
            const hasSubcatMatch = grp.target_subcategory_id && prodInfo?.subcategory_id && grp.target_subcategory_id === prodInfo.subcategory_id;

            if (hasOverride || hasCategoryMatch || hasSubcatMatch) {
              mapping[`dyn_${prodId}`] = grp.name;
              mapping[prodId] = grp.name;
              mapping[`_meta_dyn_${prodId}`] = groupMeta;
              mapping[`_meta_${prodId}`] = groupMeta;
            }
          });
        });
      }
    }
  } catch (e) {
    failed = true;
    console.error("Erreur chargement mapping option groups :", e);
  }

  return { mapping, failed };
};

/**
 * 🟢 2. FORMATEUR ET REGROUPEUR DES OPTIONS (RÉSOLUTION NAME_KDS DEPUIS SUPABASE)
 */
export const getFormattedOrderOptions = (
  item: any, 
  groupMapping: Record<string, any> = {},
  optionsOrIsKitchen: boolean | { isKitchen?: boolean } = false
): FormattedOptionGroup[] => {
  const isKitchen = typeof optionsOrIsKitchen === 'boolean' 
    ? optionsOrIsKitchen 
    : Boolean(optionsOrIsKitchen?.isKitchen);

  const isSolo = checkIsSolo(item);
  let rawOptions: any[] = [];

  if (item.boisson) {
    rawOptions.push({
      id: item.boisson.id,
      name: typeof item.boisson === 'string' ? item.boisson : (item.boisson.name || ''),
      name_kds: typeof item.boisson === 'object' ? (item.boisson.name_kds || item.boisson.kds_name) : undefined,
      price: safeParseFloat(item.boisson.price),
      group_name: 'BOISSONS',
      hide_if_solo: true,
      show_on_kds: false
    });
  }
  if (item.accompagnement) {
    rawOptions.push({
      id: item.accompagnement.id,
      name: typeof item.accompagnement === 'string' ? item.accompagnement : (item.accompagnement.name || ''),
      name_kds: typeof item.accompagnement === 'object' ? (item.accompagnement.name_kds || item.accompagnement.kds_name) : undefined,
      price: safeParseFloat(item.accompagnement.price),
      group_name: 'ACCOMPAGNEMENTS',
      hide_if_solo: true,
      show_on_kds: true
    });
  }

  let primaryOpts: any[] = [];
  if (Array.isArray(item.selectedSubOptions) && item.selectedSubOptions.length > 0) primaryOpts = item.selectedSubOptions;
  else if (Array.isArray(item.flatOptions) && item.flatOptions.length > 0) primaryOpts = item.flatOptions;
  else if (Array.isArray(item.options) && item.options.length > 0) primaryOpts = item.options;
  else if (Array.isArray(item.selections) && item.selections.length > 0) primaryOpts = item.selections;
  else if (Array.isArray(item.directSubOptions) && item.directSubOptions.length > 0) primaryOpts = item.directSubOptions;

  primaryOpts.forEach(sub => {
    if (!sub) return;
    if (sub.options && Array.isArray(sub.options)) {
      const grpName = sub.group_name || sub.name || sub.groupName;
      sub.options.forEach(o => { 
        if (o) rawOptions.push({ ...o, group_name: o.group_name || grpName }); 
      });
    } else if (typeof sub === 'object') {
      rawOptions.push(sub);
    } else if (typeof sub === 'string') {
      rawOptions.push({ name: sub, price: 0 });
    }
  });

  const optionsByCategory = new Map<string, { originalGroupName: string; sortKds: number; items: FormattedOptionItem[] }>();
  const processedSansNames = new Set<string>();

  const removedIngs = item.removedIngredients || item.product?.removedIngredients || [];
  if (Array.isArray(removedIngs) && removedIngs.length > 0) {
    const catKey = 'INGRÉDIENTS';
    if (!optionsByCategory.has(catKey)) {
      optionsByCategory.set(catKey, { originalGroupName: catKey, sortKds: -1000, items: [] });
    }

    removedIngs.forEach((ing: any) => {
      const ingName = typeof ing === 'string' ? ing : (ing.name || ing.ingredient_name);
      if (ingName) {
        const normName = String(ingName).trim().toUpperCase();
        const displayName = normName.startsWith('SANS ') ? normName : `SANS ${normName}`;
        
        if (!processedSansNames.has(displayName)) {
          processedSansNames.add(displayName);
          optionsByCategory.get(catKey)!.items.push({ 
            id: ing.id,
            name: displayName, 
            name_kds: displayName,
            price: 0, 
            qty: 1, 
            isSans: true,
            kdsSortOrder: -1000
          });
        }
      }
    });
  }

  rawOptions.forEach(opt => {
    if (!opt) return;

    const strOptId = opt.id ? String(opt.id) : '';
    const cleanOptId = strOptId.replace('dyn_', '');
    const explicitGrpId = opt.option_group_id || opt.group_id;

    const mappedByOptId = groupMapping[strOptId] || groupMapping[cleanOptId] || groupMapping[`dyn_${cleanOptId}`];
    const mappedByGrpId = explicitGrpId ? groupMapping[`grp_${explicitGrpId}`] : null;

    let candidateGroup = opt.group_name || opt.option_group_name || opt.groupName || opt.group || opt.step_name;
    if (candidateGroup && (candidateGroup.toLowerCase() === 'option' || candidateGroup.toLowerCase() === 'options')) {
      candidateGroup = null;
    }

    const fallbackType = opt.type && opt.type.toLowerCase() !== 'option' && opt.type.toLowerCase() !== 'options' ? opt.type : null;
    const finalGroupName = mappedByGrpId || mappedByOptId || candidateGroup || fallbackType || 'OPTIONS';
    const cleanCategoryKey = String(finalGroupName).trim().toUpperCase();

    const groupMeta: GroupMeta | null = 
      (explicitGrpId ? (groupMapping[`_meta_grp_${explicitGrpId}`] || groupMapping[`_meta_${explicitGrpId}`]) : null) ||
      groupMapping[`_meta_${strOptId}`] ||
      groupMapping[`_meta_${cleanOptId}`] ||
      groupMapping[`_meta_dyn_${cleanOptId}`] ||
      groupMapping[`_meta_name_${cleanCategoryKey}`] ||
      null;

    const isShowOnKds = opt.show_on_kds !== false && groupMeta?.show_on_kds !== false;
    if (isKitchen && !isShowOnKds) {
      return;
    }

    const isHideIfSolo = 
      opt.hide_if_solo === true || 
      opt.is_hide_if_solo === true || 
      opt.group_hide_if_solo === true ||
      groupMeta?.hide_if_solo === true;

    if (isKitchen && isSolo && isHideIfSolo) {
      return;
    }

    // 🟢 RÉSOLUTION DIRECTE DEPUIS SUPABASE (priorité sur le mapping BDD, puis sur l'objet)
    const dbKdsName = groupMapping[`opt_kds_${strOptId}`] || groupMapping[`opt_kds_${cleanOptId}`];
    const directKds = dbKdsName || opt.name_kds || opt.kds_name || opt.nameKds;

    const regularName = typeof opt === 'string' ? opt : (opt.name || opt.option_name || opt.title || opt.value || '');
    const rawName = isKitchen && directKds ? directKds : regularName;

    const name = String(rawName).trim();
    if (!name || name.toLowerCase() === 'option' || name.toLowerCase() === 'options...') return;

    const upperName = name.toUpperCase();
    const isSans = opt.groupName === 'Sans' || opt.group_name === 'Sans' || upperName.startsWith('SANS ') || !!opt.isRemoved || !!opt.isSans || !!opt.is_sans;
    const displayName = isSans && !upperName.startsWith('SANS ') ? `SANS ${upperName}` : upperName;

    if (isSans) {
      if (processedSansNames.has(displayName)) return;
      processedSansNames.add(displayName);

      const catKey = 'INGRÉDIENTS';
      if (!optionsByCategory.has(catKey)) {
        optionsByCategory.set(catKey, { originalGroupName: catKey, sortKds: -1000, items: [] });
      }
      optionsByCategory.get(catKey)!.items.push({ 
        id: opt.id,
        name: displayName, 
        name_kds: displayName,
        price: 0, 
        qty: 1, 
        isSans: true,
        kdsSortOrder: -1000
      });
      return;
    }

    const groupSortKds = Number(
      groupMeta?.sort_kds !== undefined && groupMeta?.sort_kds !== null
        ? groupMeta.sort_kds
        : (opt.sort_kds !== undefined && opt.sort_kds !== null
            ? opt.sort_kds
            : (opt.step_order !== undefined && opt.step_order !== null ? opt.step_order : 0))
    );
    const itemSortKds = Number(opt.sort_kds ?? opt.sort_order ?? opt._print_order ?? 0);
    // Option prise en plusieurs exemplaires (appli) : quantité et montant de la ligne
    const optQty = quantiteOption(opt);
    const price = arrondi(prixOption(opt) * optQty);

    if (!optionsByCategory.has(cleanCategoryKey)) {
      optionsByCategory.set(cleanCategoryKey, {
        originalGroupName: cleanCategoryKey,
        sortKds: groupSortKds,
        items: []
      });
    } else {
      const existingGrp = optionsByCategory.get(cleanCategoryKey)!;
      if (existingGrp.sortKds === 0 && groupSortKds !== 0) {
        existingGrp.sortKds = groupSortKds;
      }
    }

    const grpEntry = optionsByCategory.get(cleanCategoryKey)!;
    const existing = grpEntry.items.find(o => o.name.toUpperCase() === displayName && !o.isSans);

    if (existing) {
      existing.qty += optQty;
      existing.price = arrondi(existing.price + price);
    } else {
      grpEntry.items.push({ 
        id: opt.id,
        name: displayName, 
        name_kds: directKds || displayName,
        price: price, 
        qty: optQty, 
        isSans: false,
        kdsSortOrder: itemSortKds
      });
    }
  });

  const groupsList = Array.from(optionsByCategory.entries()).map(([groupKey, data]) => {
    data.items.sort((a, b) => (a.kdsSortOrder ?? 0) - (b.kdsSortOrder ?? 0));
    return {
      groupName: '',
      originalGroupName: groupKey,
      kdsSortOrder: data.sortKds,
      items: data.items
    };
  });

  groupsList.sort((a, b) => {
    const orderA = a.originalGroupName === 'INGRÉDIENTS' ? -1000 : (a.kdsSortOrder ?? 0);
    const orderB = b.originalGroupName === 'INGRÉDIENTS' ? -1000 : (b.kdsSortOrder ?? 0);
    return orderA - orderB;
  });

  return groupsList;
};

/**
 * 🟢 3. PAYLOAD TICKET CLIENT (AVEC COMPLÉMENT ET NOTE)
 */
/**
 * Les anciennes commandes caisse enregistraient l'adresse sous la forme "12 rue X - Bât B"
 * ET le complément "Bât B" à part. On retire le complément collé en fin d'adresse
 * pour ne pas l'afficher deux fois.
 */
export const stripComplementFromAddress = (address?: string | null, complement?: string | null): string => {
  const addr = String(address || '').trim();
  const comp = String(complement || '').trim();
  if (!addr || !comp) return addr;
  const suffix = ` - ${comp}`;
  return addr.endsWith(suffix) ? addr.slice(0, -suffix.length).trim() : addr;
};

/**
 * Paiement fractionné imprimé sur le ticket : « MIXTE C.B. 10,00 / ESP. 5,00 ».
 * L'imprimante (exe) reconnaît « espèce », « cb », « ticket »… dans le libellé et n'en garde qu'un :
 * « Fractionné (CB + Espèces) » sortait « ESPÈCES ». Ce libellé ne contient aucun de ces mots,
 * il est donc imprimé tel quel.
 */
export const splitPaymentReceiptLabel = (raw: string): string => {
  const parts = [...String(raw).matchAll(/([A-Za-zÀ-ÿ. ]+?)\s*:\s*([\d]+(?:[.,]\d+)?)/g)].map(([, name, amount]) => {
    const n = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const label = n.includes('esp') || n.includes('cash') ? 'ESP.'
      : n.includes('cb') || n.includes('carte') || n.includes('card') ? 'C.B.'
      : n.includes('tr') || n.includes('ticket') || n.includes('resto') ? 'T.R.'
      : name.trim().toUpperCase().replace(/ESPECES?|CARTE|TICKET|RESTO|CASH/gi, '').trim() || 'AUTRE';
    return `${label} ${Number(String(amount).replace(',', '.')).toFixed(2).replace('.', ',')}`;
  });
  return parts.length ? `MIXTE ${parts.join(' / ')}` : 'MIXTE';
};

/** Nom du client à imprimer sur le ticket cuisine (rien pour le nom par défaut de la caisse). */
export const kitchenCustomerName = (name: unknown): string => {
  const n = String(name ?? '').trim();
  return /^client( caisse| web)?$/i.test(n) ? '' : n.slice(0, 40);
};

/** Source unique de vérité : commande déjà réglée (is_paid ou payment_status). */
export const isOrderPaid = (order: any): boolean => {
  if (order?.is_paid === true) return true;
  const ps = String(order?.payment_status || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  return ps === 'paid' || ps === 'succeeded' || ps === 'completed' || ps === 'paye';
};

/**
 * Libellé clair du statut de règlement pour le ticket imprimé (livreur + caisse).
 * Évite volontairement les mots-clés écrasés par l'exe d'impression installé
 * (« espece », « cash », « counter », « carte », « cb », « card », « sumup », « ticket », « resto », « attente », « pending »)
 * afin que le statut « PAYE » ou « NON PAYE - A ENCAISSER » soit toujours imprimé tel quel.
 */
export const formatOrderPaymentForReceipt = (order: any): string => {
  const rawMethod = String(order?.payment_method || order?.paymentMethod || '').trim();
  const norm = rawMethod.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const ps = String(order?.payment_status || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

  if (ps === 'refunded' || ps === 'rembourse') return 'REMBOURSE';

  const isPaid = isOrderPaid(order);

  if (norm.includes('fractionn') || norm.includes('mixte')) {
    const splitLabel = splitPaymentReceiptLabel(rawMethod);
    return isPaid ? `PAYE - ${splitLabel}` : `NON PAYE - ${splitLabel}`;
  }

  let methodCode = '';
  if (
    norm.includes('carte') ||
    /\bcb\b/.test(norm) ||
    norm.includes('card') ||
    norm.includes('sumup') ||
    norm.includes('stripe') ||
    norm.includes('terminal') ||
    norm.includes('online') ||
    norm.includes('ligne')
  ) {
    methodCode = 'C.B.';
  } else if (norm.includes('ticket') || norm.includes('resto') || /\btr\b/.test(norm)) {
    methodCode = 'T.R.';
  } else if (
    norm.includes('espece') ||
    norm.includes('cash') ||
    norm === 'counter' ||
    norm === 'comptoir'
  ) {
    methodCode = 'ESP.';
  }

  const origin = String(order?.order_origin || '').toLowerCase();
  // Commande appli réglée au comptoir : pas de paiement en ligne enregistré sur la commande
  const payeeAuComptoir = !!order && 'sumup_checkout_id' in order && !order.sumup_checkout_id;
  const isOnlinePayment =
    isPaid &&
    !payeeAuComptoir &&
    (origin === 'app' || origin === 'web' || norm.includes('stripe') || norm.includes('online') || norm.includes('ligne')) &&
    methodCode === 'C.B.';

  if (isPaid) {
    if (isOnlinePayment) return 'PAYE EN LIGNE (C.B.)';
    return methodCode ? `PAYE (${methodCode})` : 'PAYE';
  }

  return methodCode ? `NON PAYE - A ENCAISSER (${methodCode})` : 'NON PAYE - A ENCAISSER';
};

export const buildClientReceiptPayload = (params: {
  restaurantId?: string | null;
  restaurantInfo: { name?: string; restaurant_name?: string; address?: string | null; phone?: string | null; tva?: number; logoUrl?: string | null };
  orderNumber: string;
  orderType: string;
  paymentMethod: string;
  items: any[];
  subtotal: number;
  deliveryFee?: number;
  finalTotal: number;
  cashAmount?: number;
  clientInfo?: any;
  groupMapping?: Record<string, any>;
  orderDate?: string;
}) => {
  const {
    restaurantId,
    restaurantInfo,
    orderNumber,
    orderType,
    paymentMethod,
    items,
    deliveryFee = 0,
    finalTotal,
    cashAmount = 0,
    clientInfo,
    groupMapping = {},
    orderDate
  } = params;

  let rawPayment = String(paymentMethod || 'Espèces').trim();
  const pLower = rawPayment.toLowerCase();
  const pNorm = pLower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  // 🟢 Normalisation cohérente avec CartContext et Caisse
  // Préserve intacts les libellés explicites PAYE / NON PAYE / A REGLER / REMBOURSE (compat exe installé)
  if (
    pNorm.startsWith('paye') ||
    pNorm.startsWith('non paye') ||
    pNorm.startsWith('a regler') ||
    pNorm.startsWith('rembourse')
  ) {
    rawPayment = String(paymentMethod).trim();
  } else if (pLower.includes('fractionn') || pLower.includes('mixte')) {
    rawPayment = splitPaymentReceiptLabel(String(paymentMethod).trim());
  } else if (
    pLower.includes('carte') || 
    pLower.includes('cb') || 
    pLower.includes('card') || 
    pLower.includes('sumup') ||
    pLower.includes('stripe') ||
    pLower.includes('terminal')
  ) {
    rawPayment = 'Carte bancaire';
  } else if (pLower.includes('ticket') || pLower.includes('resto') || pLower.includes('tr')) {
    rawPayment = 'Titre restaurant';
  } else if (pLower.includes('attente') || pLower.includes('pending')) {
    rawPayment = 'En attente';
  } else if (
    pLower.includes('espece') || 
    pLower.includes('espèces') || 
    pLower.includes('cash') || 
    pLower === 'counter' || 
    pLower === 'comptoir'
  ) {
    rawPayment = 'Espèces';
  } else {
    rawPayment = String(paymentMethod || 'Espèces').trim();
  }

  const formattedItems = (items || []).map(item => {
    const isSolo = checkIsSolo(item);
    const optionGroups = getFormattedOrderOptions(item, groupMapping, false);
    const notes = optionGroups.flatMap(grp => grp.items.map(opt => ({
      id: opt.id,
      name: (grp.groupName ? `${grp.groupName}: ` : '') + (opt.qty > 1 ? `${opt.qty}x ` : '') + opt.name,
      price: opt.price || 0,
      isSans: opt.isSans
    })));

    const rawName = item.name || item.product?.name || 'Produit';
    const finalItemName = formatProductName(rawName, isSolo);

    return {
      id: item.id || item.product?.id,
      qty: item.quantity || item.qty || 1,
      name: finalItemName,
      // Prix HORS options : l'imprimante ajoute elle-même le prix de chaque option (notes).
      // Borne / app enregistrent item.price options comprises : sans ça, les suppléments sont comptés deux fois.
      unitPrice: resolveBaseUnitPrice(item, groupMapping),
      notes,
      // Catégorie du produit (la caisse la range dans product.category) : sert au routage par catégorie
      categoryName: item.product?.category_name || item.product?.category || item.category_name || item.category || ''
    };
  });

  const restoName = restaurantInfo?.restaurant_name || restaurantInfo?.name || 'VOTRE RESTAURANT';

  const customerName = clientInfo?.name || clientInfo?.customer_name || '';
  const addressComplement = clientInfo?.customer_address_complement || clientInfo?.address_complement || clientInfo?.additionalInfo || '';
  const customerAddress = stripComplementFromAddress(clientInfo?.address || clientInfo?.customer_address || '', addressComplement);
  const customerPhone = clientInfo?.phone || clientInfo?.customer_phone || '';
  const comment = flattenTicketComment(clientInfo?.comment || clientInfo?.notes || clientInfo?.deliveryNotes || '');

  return {
    restaurant_id: restaurantId,
    restaurantId: restaurantId,
    orderType,
    order_number: orderNumber,
    orderNumber: orderNumber,
    orderDate: orderDate || new Date().toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    restaurant_name: restoName,
    restaurantName: restoName,
    restaurantAddress: restaurantInfo?.address || null,
    restaurantPhone: restaurantInfo?.phone || null,
    restaurantLogoUrl: restaurantInfo?.logoUrl || null,
    payment_method: rawPayment,
    paymentMethod: rawPayment,
    cash_amount: cashAmount,
    tva: restaurantInfo?.tva || 10,
    items: formattedItems,
    total_price: finalTotal,
    total: finalTotal,
    customer_name: customerName,
    customer_phone: customerPhone,
    customer_address: customerAddress,
    customer_address_complement: addressComplement,
    comment: comment,
    delivery: orderType.toUpperCase().includes('LIVRAISON') ? {
      customerName,
      name: customerName,
      address: customerAddress,
      address_complement: addressComplement,
      additionalInfo: addressComplement,
      phone: customerPhone,
      deliveryNotes: comment,
      notes: comment,
      fee: deliveryFee
    } : undefined
  };
};

/**
 * 🟢 4. PAYLOAD BON CUISINE (TRANSMISSION DIRECTE DU NOM KDS ET DU COMPLÉMENT)
 */
export const buildKitchenReceiptPayload = (params: {
  orderNumber: string;
  orderType: string;
  items: any[];
  groupMapping?: Record<string, any>;
  orderDate?: string;
  customer_name?: string;
  customer_address?: string;
  customer_address_complement?: string;
  comment?: string;
  /** Gros bandeau au-dessus du numéro (ex. « COMMANDE APP ») */
  banner?: string;
  bannerSub?: string;
}) => {
  const { 
    orderNumber, 
    orderType, 
    items, 
    groupMapping = {}, 
    orderDate,
    customer_name = '',
    customer_address = '',
    customer_address_complement = '',
    comment = '',
    banner = '',
    bannerSub = ''
  } = params;

  const formattedItems = (items || []).map(item => {
    const isSolo = checkIsSolo(item);
    const optionGroups = getFormattedOrderOptions(item, groupMapping, { isKitchen: true });
    
    const notes = optionGroups.flatMap(grp => grp.items.map(opt => ({
      id: opt.id,
      name: (opt.qty > 1 ? `${opt.qty}x ` : '') + (opt.name_kds || opt.name),
      // L'imprimante cuisine lit name_kds en priorité : la quantité doit y figurer aussi
      name_kds: (opt.qty > 1 ? `${opt.qty}x ` : '') + (opt.name_kds || opt.name),
      isSans: opt.isSans,
      group_name: grp.originalGroupName || ''
    })));

    const rawName = item.name_kds || item.product?.name_kds || item.name || item.product?.name || 'Produit';
    const finalItemName = formatProductName(rawName, isSolo);

    return {
      id: item.id || item.product?.id,
      qty: item.quantity || item.qty || 1,
      name: finalItemName,
      name_kds: item.name_kds || item.product?.name_kds || finalItemName,
      unitPrice: 0,
      notes,
      options: notes,
      // Catégorie du produit (la caisse la range dans product.category) : sert au routage par catégorie
      categoryName: item.product?.category_name || item.product?.category || item.category_name || item.category || ''
    };
  });

  // Nom du client en petit SOUS le numéro, dans le bandeau noir du bon cuisine (une seule fois :
  // il n'est plus répété en bas). Passé avec le numéro : le modèle de ticket de l'exe Windows reste le même.
  const headerName = kitchenCustomerName(customer_name).toUpperCase().slice(0, 24).trim();
  const safeName = headerName.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c] as string));
  const numberWithName = headerName
    ? `${orderNumber}<div style="font-size:15px;font-weight:900;letter-spacing:0;line-height:1.1;margin-top:1px;">${safeName}</div>`
    : orderNumber;
  // Bandeau (ex. « COMMANDE APP ») dans la bande noire, au-dessus du numéro : passe lui aussi
  // avec le numéro, donc imprimé tel quel par l'exe Windows actuel comme par les caisses Android.
  const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c] as string));
  const bannerHtml = banner
    ? `<div style="font-size:21px;font-weight:900;letter-spacing:1px;white-space:nowrap;line-height:1.1;padding-bottom:3px;margin-bottom:3px;border-bottom:2px solid #fff;">${esc(banner)}</div>`
      + (bannerSub ? `<div style="font-size:16px;font-weight:900;letter-spacing:1px;line-height:1.1;margin-bottom:3px;">${esc(bannerSub)}</div>` : '')
    : '';
  const headerNumber = bannerHtml + numberWithName;

  return {
    orderType: `CUISINE - ${orderType}`,
    order_number: orderNumber,
    orderNumber: headerNumber,
    orderDate: orderDate || new Date().toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    restaurant_name: 'CUISINE',
    restaurantName: 'CUISINE',
    items: formattedItems,
    customer_name: headerName ? '' : customer_name,
    customer_address,
    customer_address_complement,
    comment: flattenTicketComment(comment),
    total: 0
  };
};

/**
 * 🟢 5. MAPPING POUR OBJET SUPABASE 'ORDERS'
 */
export const buildReceiptPayloadFromOrder = async (
  order: any,
  optionGroupMapping: Record<string, any> = {},
  prefixOrderType: string = ''
) => {
  if (!order) return null;

  let rawItems: any[] = [];
  try {
    let details = typeof order.order_details === 'string' ? JSON.parse(order.order_details) : order.order_details;
    if (Array.isArray(details)) rawItems = details;
    else if (details && Array.isArray(details.items)) rawItems = details.items;
    else if (details && Array.isArray(details.cart)) rawItems = details.cart;
    else if (details) rawItems = [details];
  } catch (e) {
    rawItems = [];
  }

  let restoInfo = {
    name: 'VOTRE RESTAURANT',
    restaurant_name: 'VOTRE RESTAURANT',
    address: null as string | null,
    phone: null as string | null,
    tva: 10,
    logoUrl: null as string | null
  };

  const targetRestoId = order.restaurant_id || localStorage.getItem('pos_restaurant_id');

  if (targetRestoId) {
    try {
      const { data: lu, error: luErr } = await supabase
        .from('restaurants')
        .select('name, restaurant_name, address, phone, tva, logo_url')
        .eq('id', targetRestoId)
        .maybeSingle();
      // Sans réseau : dernières informations connues, pas « VOTRE RESTAURANT »
      const cleResto = `ticket_resto_${targetRestoId}`;
      let restoData: any = lu;
      try {
        if (lu) localStorage.setItem(cleResto, JSON.stringify(lu));
        else if (luErr) restoData = JSON.parse(localStorage.getItem(cleResto) || 'null');
      } catch { /* copie facultative */ }

      if (restoData) {
        restoInfo = {
          name: nomDuMagasin(targetRestoId, restoData.restaurant_name || restoData.name || 'VOTRE RESTAURANT', order.magasin),
          restaurant_name: nomDuMagasin(targetRestoId, restoData.restaurant_name || restoData.name || 'VOTRE RESTAURANT', order.magasin),
          address: restoData.address || null,
          phone: restoData.phone || null,
          tva: (restoData.tva !== null && restoData.tva !== undefined) ? Number(restoData.tva) : 10,
          logoUrl: restoData.logo_url || null
        };
      }
    } catch (e) {}
  }

  const ORDER_TYPE_LABELS: Record<string, string> = {
    [ORDER_TYPE_ID.SUR_PLACE]: 'SUR PLACE',
    [ORDER_TYPE_ID.EMPORTER]: 'EMPORTER',
    [ORDER_TYPE_ID.LIVRAISON]: 'LIVRAISON'
  };

  let rawTypeLabel = String(order.order_type || '').toUpperCase();
  if (!rawTypeLabel || rawTypeLabel === 'UNDEFINED') {
    rawTypeLabel = ORDER_TYPE_LABELS[order.order_type_id] || 'SUR PLACE';
  }

  // 🟢 Fix : concaténation propre sans saut de ligne accidentel ni résidu de git diff
  const finalOrderType = prefixOrderType ? `${prefixOrderType} - ${rawTypeLabel}` : rawTypeLabel;

  // Remise de la caisse : même ligne qu'à l'encaissement, si c'est bien elle qui explique l'écart avec le total
  const remise = Number(order.discount_amount) || 0;
  const totalPaye = Number(order.total_price || order.total || 0);
  if (remise > 0 && totalPaye > 0) {
    const lignes = somme(rawItems.map((l) => savedLineTotal(l, optionGroupMapping)));
    if (Math.abs(lignes + Number(order.delivery_fee || 0) - remise - totalPaye) < 0.02) {
      rawItems = [...rawItems, { name: `REMISE ${order.coupon_title || ''}`.trim(), quantity: 1, price: -remise, isSolo: false }];
    }
  }

  const payload: any = buildClientReceiptPayload({
    restaurantId: targetRestoId,
    restaurantInfo: restoInfo,
    orderNumber: String(order.order_number || order.number || order.id || '001'),
    orderType: finalOrderType,
    paymentMethod: formatOrderPaymentForReceipt(order),
    items: rawItems,
    subtotal: Number(order.total_price || order.total || 0),
    deliveryFee: Number(order.delivery_fee || 0),
    finalTotal: Number(order.total_price || order.total || 0),
    cashAmount: Number(order.cash_amount || 0),
    clientInfo: {
      name: order.customer_name,
      phone: order.customer_phone,
      address: order.customer_address,
      customer_address_complement: order.customer_address_complement || order.address_complement,
      comment: order.comment || order.notes
    },
    groupMapping: optionGroupMapping,
    orderDate: order.created_at ? new Date(order.created_at).toLocaleString('fr-FR') : undefined
  });

  // Bandeau noir cohérent sur TOUTES les impressions & réimpressions de commandes App
  if (isAppOrder(order)) {
    const forTime = plannedForLabel(order);
    payload.topBanner = 'COMMANDE APP';
    payload.topBannerSub = [isOrderPaid(order) ? 'DÉJÀ PAYÉE' : 'À ENCAISSER', forTime].filter(Boolean).join('\n');
  }

  return payload;
};
/** Commande passée sur l'appli client ? */
export const isAppOrder = (order: any) => String(order?.order_origin || '').toLowerCase() === 'app';

/** Heure prévue (« POUR 20:30 ») quand la commande est pour bien plus tard que l'heure où elle a été passée */
export const plannedForLabel = (order: any): string => {
  const planned = order?.scheduled_time ? new Date(order.scheduled_time) : null;
  const created = new Date(order?.created_at || Date.now());
  if (!planned || isNaN(planned.getTime())) return '';
  if (planned.getTime() - created.getTime() < 30 * 60000) return '';
  return `POUR ${String(planned.getHours()).padStart(2, '0')}:${String(planned.getMinutes()).padStart(2, '0')}`;
};
