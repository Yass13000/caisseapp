// @ts-nocheck
import { choixOfferts, ecartMenuSeul, premierPrix, prixEtapeModifiee, prixFormule, prixFormuleModifiee, prixOption, prixProduitEnOption, quantiteOption, somme, type ChoixFacture } from '@/lib/prix';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { supabase, RESTAURANT_ID, getActiveRestaurantId } from '@/lib/supabaseClient';
import {
  getOptionsSnapshot, snapshotRules, snapshotProductSubGroups, snapshotIngredients,
  snapshotOptionSubGroups, snapshotGroupProducts
} from '@/features/menu/optionsPreload';
import { HelpButton } from '@/components/help/HelpCenter';
import { toast } from 'sonner';

export interface CustomizationOption { 
  id: number | string; 
  name: string; 
  price: number;
  type?: string;
  image?: string;
  description?: string;
  sort_order?: number;
  is_dynamic?: boolean;
  original_product_id?: number;
  group_name?: string;
  option_group_name?: string;
  groupName?: string;
  option_group_id?: number | string;
  is_menu?: boolean;
  hide_if_solo?: boolean;
}

interface Ingredient { 
  id: number; 
  product_id?: number; 
  name: string; 
  image_url?: string | null; 
  is_available?: boolean; 
}

interface StepData { 
  id: string; 
  min_choices: number; 
  max_choices: number; 
  step_order: number; 
  group_name: string; 
  allow_multiple: boolean; 
  options: CustomizationOption[]; 
  isSubOption?: boolean; 
  isIngredientStep?: boolean;
  free_choices_count?: number; 
  option_group_id?: number | string;
  is_menu?: boolean;
  hide_if_solo?: boolean;
}

const cleanId = (id: any) => {
  if (id === undefined || id === null) return '';
  return String(id).replace(/^dyn_/, '').trim();
};

/**
 * Parent d'un groupe de sous-options : une vraie option (option_id) ou un produit
 * importé dans une étape (import_product_id, affiché comme l'option « dyn_<id> »).
 * Les deux sont distingués pour qu'un produit n°754 ne récupère pas les sous-options de l'option n°754.
 */
const parentKeyOfGroup = (g: any) => (g?.import_product_id != null ? `p${g.import_product_id}` : `o${cleanId(g?.option_id)}`);
const parentKeyOfOption = (opt: any) => (/^dyn_/.test(String(opt?.id ?? '')) ? `p${cleanId(opt.id)}` : `o${cleanId(opt?.id)}`);

const normalizeStr = (s: any) => String(s || '')
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .trim();

// Formatage du nom : garantit "Menu ..." en mode menu et "... Seul" en mode seul
const formatProductName = (name: string, isSolo: boolean, isCatMenu: boolean = true) => {
  if (!name) return '';
  if (!isCatMenu) return name;

  const cleanName = name
    .replace(/^menu\s+/i, '')
    .replace(/\s+seul\b/i, '')
    .replace(/\bseul\b/i, '')
    .trim();

  if (!isSolo) {
    return `Menu ${cleanName}`;
  }
  return `${cleanName} Seul`;
};

// Détection centralisée des étapes masquées en mode Solo
const isStepHiddenInSolo = (step: { is_menu?: boolean; hide_if_solo?: boolean; group_name?: string }) => {
  if (step.hide_if_solo === true || step.is_menu === true) return true;
  const name = String(step.group_name || '').toLowerCase();
  if (/\b(boissons?|accompagnements?|frites?)\b/i.test(name)) return true;
  return false;
};

// Parser universel pour excluded_product_ids
const parseExcludedProductIds = (raw: any): Set<string> => {
  const result = new Set<string>();
  if (!raw) return result;
  
  if (Array.isArray(raw)) {
    raw.forEach(x => {
      if (x !== null && x !== undefined) {
        result.add(String(x).trim().replace(/^dyn_/, ''));
      }
    });
    return result;
  }
  
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        parsed.forEach(x => {
          if (x !== null && x !== undefined) {
            result.add(String(x).trim().replace(/^dyn_/, ''));
          }
        });
        return result;
      }
    } catch {}
    const cleaned = trimmed.replace(/^[{}\[\]]+|[{}\[\]]+$/g, '');
    cleaned.split(',').forEach(x => {
      const val = x.trim().replace(/^["']+|["']+$/g, '').replace(/^dyn_/, '');
      if (val) result.add(val);
    });
  }
  return result;
};

// Extracteur universel de choix
const extractAllChoicesFromSource = (...sources: any[]): any[] => {
  const flat: any[] = [];

  const traverse = (val: any, key?: string) => {
    if (!val) return;
    if (key === 'ingredients' || key === 'global_ingredients' || key === 'product_ingredients' || key === 'removedIngredients') {
      return;
    }
    if (Array.isArray(val)) {
      val.forEach(item => traverse(item));
      return;
    }
    if (typeof val === 'object') {
      if (Array.isArray(val.options)) {
        val.options.forEach(opt => {
          flat.push({
            ...opt,
            groupName: val.groupName || opt.groupName,
            groupId: val.groupId ?? opt.groupId
          });
        });
      } else if (Array.isArray(val.sub_choices) && val.sub_choices.length > 0) {
        // Option regroupée « Frites (Mayo, Blanche) » : on retrouve l'option seule (prix hors sauces)
        // puis chaque sous-option, pour que la modification ne compte pas les sauces deux fois.
        const subTotal = somme(val.sub_choices.map((c: any) => c?.price));
        const own = (v: any) => (v === undefined || v === null || isNaN(Number(v)) ? v : Math.max(0, somme([v, -subTotal])));
        const baseName = String(val.name || '').replace(/\s*\([^()]*\)\s*$/, '');
        flat.push({ ...val, name: baseName, option_name: baseName, price: own(val.price), unit_price: own(val.unit_price), effective_price: own(val.effective_price), sub_choices: undefined });
        val.sub_choices.forEach((c: any) => flat.push({ ...c, isSubOption: true }));
      } else if (val.id !== undefined || val.name !== undefined) {
        flat.push(val);
      } else {
        Object.entries(val).forEach(([k, v]) => traverse(v, k));
      }
    }
  };

  sources.forEach(src => traverse(src));
  return flat;
};


/**
 * Sous-options d'une option fusionnées dans son nom et son prix :
 * Frites (0 €) + Mayonnaise (1 €) + Ketchup (1 €) → « Frites (Mayonnaise, Ketchup) » à 2 €.
 * Les choix restent lisibles dans sub_choices.
 */
const mergeChildChoices = (list: any[]): any[] => {
  const out: any[] = [];
  for (const o of list) {
    const parent = out[out.length - 1];
    if (o?._child && parent) {
      (parent.sub_choices ||= []).push({ id: o.id, name: o.name, price: Number(o.price) || 0 });
    } else {
      const copy = { ...o };
      delete copy._child;
      out.push(copy);
    }
  }
  return out.map((p) => {
    if (!p.sub_choices?.length) return p;
    const name = `${p.name} (${p.sub_choices.map((c: any) => c.name).join(', ')})`;
    const price = somme([p.price, ...p.sub_choices.map((c: any) => c.price)]);
    const merged: any = { ...p, name, option_name: name, price };
    if (p.unit_price !== undefined) merged.unit_price = price;
    if (p.effective_price !== undefined) merged.effective_price = price;
    return merged;
  });
};

/** Un choix vendu en plusieurs exemplaires (« 2 × Cheddar » de l'appli) redevient autant de choix */
const unParUn = (list: any[]): any[] =>
  list.flatMap((c) => (c && typeof c === 'object' ? Array.from({ length: quantiteOption(c) }, () => c) : [c]));

const cleChoix = (o: any): string => cleanId(o?.id ?? o?.option_id) || normalizeStr(o?.name || o?.option_name);
const memeGroupe = (step: any, o: any): boolean => {
  const id = o?.option_group_id ?? o?.group_id ?? o?.groupId;
  const nom = normalizeStr(o?.groupName || o?.group_name || o?.option_group_name || '');
  return (id !== undefined && id !== null && String(step.option_group_id) === String(id)) || (!!nom && normalizeStr(step.group_name) === nom);
};

/** `vendu` : ligne du ticket en cours de modification, avec son prix hors options et ses choix facturés */
const OptionsModal = ({ product, onAddToCart, onClose, initialSelections, vendu = null }: any) => {
  const venduRef = useRef<{ prix: number; options: any[] } | null>(vendu);
  const etaitSeulRef = useRef(false);
  /** Choix déjà facturés, par étape : ce qui n'est pas touché garde son prix */
  const [choixVendus, setChoixVendus] = useState<Record<string, ChoixFacture[]>>({});
  const choixVendusRef = useRef(choixVendus);
  choixVendusRef.current = choixVendus;
  const prixEtapeDe = (stepId: string, sels: any[], offerts: unknown, vendus: Record<string, ChoixFacture[]>) =>
    prixEtapeModifiee(sels.map((o) => ({ cle: cleChoix(o), prix: o.price })), offerts, vendus[stepId]);
  const prixProduitChoisi = (avecMenu: boolean, type: string, ecart: number, seul: boolean): number => {
    if (product?.isReward === true) return 0;
    const prix = premierPrix(product.original_base_price, product.base_price, product.product?.price, product.price);
    return venduRef.current
      ? prixFormuleModifiee({ prix, avecMenu, type, ecart, seul, vendu: venduRef.current.prix, etaitSeul: etaitSeulRef.current })
      : prixFormule({ prix, avecMenu, type, ecart, seul });
  };

  const [currentStep, setCurrentStep] = useState(0);
  const [baseSteps, setBaseSteps] = useState<StepData[]>([]);
  const [allSubGroups, setAllSubGroups] = useState<any[]>([]);
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);
  const [removedIngredientIds, setRemovedIngredientIds] = useState<Set<number>>(new Set());
  
  const [stepSelections, setStepSelections] = useState<Record<string, CustomizationOption[]>>({});
  
  const [isCategoryMenu, setIsCategoryMenu] = useState(false);
  const [defaultType, setDefaultType] = useState<'menu' | 'solo'>('menu');
  const [isSoloMode, setIsSoloMode] = useState(() => {
    if (initialSelections?.isSolo !== undefined) return Boolean(initialSelections.isSolo);
    if (product?.isSolo === true || product?.is_solo === true || /\bseul\b/i.test(product?.name || '')) return true;
    if (String(product?.default_type).toLowerCase().trim() === 'solo') return true;
    return false;
  });
  const [soloDiscount, setSoloDiscount] = useState<number>(0);

  const [isLoading, setIsLoading] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  // Lecture des options ratée : on le dit et on propose de réessayer (jamais d'ajout sans les options)
  const [loadError, setLoadError] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);
  // Un seul ajout au ticket par ouverture, même si un appui et un minuteur arrivent ensemble
  const submittedRef = useRef(false);
  const autoNextTimerRef = useRef<any>(null);
  useEffect(() => () => clearTimeout(autoNextTimerRef.current), []);
  const [bubbleOption, setBubbleOption] = useState<{ parentItem: CustomizationOption, childGroups: any[], baseStepId: string } | null>(null);

  const onAddToCartRef = useRef(onAddToCart);
  onAddToCartRef.current = onAddToCart;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const isSoloModeRef = useRef(isSoloMode);
  isSoloModeRef.current = isSoloMode;
  const isCategoryMenuRef = useRef(isCategoryMenu);
  isCategoryMenuRef.current = isCategoryMenu;
  const defaultTypeRef = useRef(defaultType);
  defaultTypeRef.current = defaultType;
  const soloDiscountRef = useRef(soloDiscount);
  soloDiscountRef.current = soloDiscount;

  const stepSelectionsRef = useRef(stepSelections);
  stepSelectionsRef.current = stepSelections;
  const activeStepsRef = useRef<StepData[]>([]);
  const hasInitializedStepRef = useRef(false);

  const formatSubGroup = useCallback((sg: any, parentOptName?: string): StepData => {
    const groupName = parentOptName ? `${sg.name} (${parentOptName})` : sg.name;
    const isMenuGroup = sg.is_menu === true;

    const validChoices = (sg.sub_option_choices || [])
        .filter((c: any) => c.is_available !== false)
        .sort((a: any, b: any) => (a.sort_order || 0) - (b.sort_order || 0))
        .map((c: any) => ({
            id: c.id, 
            name: c.name, 
            price: c.price || 0, 
            sort_order: c.sort_order || 0, 
            group_name: groupName, 
            option_group_name: groupName, 
            groupName: groupName, 
            option_group_id: sg.id, 
            is_menu: isMenuGroup, 
            hide_if_solo: false 
        }));

    return {
        id: `sub_${sg.id}`,
        min_choices: sg.min_choices != null ? Number(sg.min_choices) : 0,
        max_choices: sg.max_choices != null ? Number(sg.max_choices) : 1,
        step_order: sg.sort_order || 0,
        group_name: groupName,
        allow_multiple: (sg.max_choices != null ? Number(sg.max_choices) : 1) > 1, 
        options: validChoices,
        isSubOption: true,
        free_choices_count: sg.free_choices_count || 0,
        option_group_id: sg.id,
        is_menu: isMenuGroup,
        hide_if_solo: false
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    
    const fetchRulesAndOptions = async () => {
      const rawProductId = product?.product?.id ?? product?.id;
      if (!rawProductId || rawProductId === 'undefined' || rawProductId === 'null') {
        if (isMounted) setIsLoading(false);
        return;
      }
      setIsLoading(true);
      setLoadError(false);
      let stepsApplied = false;

      const rawIdStr = String(rawProductId);
      const parsed = typeof rawProductId === 'number'
        ? rawProductId
        : (rawIdStr.startsWith('loaded-')
            ? parseInt(rawIdStr.split('-').pop() || '', 10)
            : parseInt(rawIdStr.split('-')[0], 10));
      const realProductId = !isNaN(parsed) ? parsed : rawProductId;
      const activeRestoId = product?.restaurant_id || product?.product?.restaurant_id || (typeof getActiveRestaurantId === 'function' ? getActiveRestaurantId() : null) || localStorage.getItem('pos_restaurant_id') || RESTAURANT_ID;

      try {
        let categoryIsMenu = false;
        let categorySoloDiscount = 0;
        let categoryDefaultType = 'menu';

        const catId = product?.category_id ?? product?.product?.category_id;
        const catName = product?.category ?? product?.product?.category;

        // Options préchargées en mémoire (ouverture instantanée) ; sinon requêtes réseau
        const snap = getOptionsSnapshot(activeRestoId);
        let categoryFromCache = false;
        if (snap) {
          const applyCat = (c: any) => {
            categoryIsMenu = c.is_menu === true || String(c.is_menu).toLowerCase() === 'true';
            categorySoloDiscount = ecartMenuSeul(c.solo_discount_price);
            categoryDefaultType = String(c.default_type || 'menu').toLowerCase().trim();
          };
          const byId = catId ? snap.categories.find((c: any) => String(c.id) === String(catId)) : null;
          if (byId) applyCat(byId);
          if (!categoryIsMenu && catName) {
            const n = String(catName).trim().toLowerCase();
            const byName = snap.categories.find((c: any) => String(c.name || '').toLowerCase() === n);
            if (byName) { applyCat(byName); categoryFromCache = true; }
          } else {
            categoryFromCache = true;
          }
        }

        if (!categoryFromCache && catId) {
          const { data: catRes } = await supabase
            .from('categories')
            .select('is_menu, solo_discount_price, default_type')
            .eq('id', catId)
            .maybeSingle();
          if (catRes) {
            categoryIsMenu = catRes.is_menu === true || String(catRes.is_menu).toLowerCase() === 'true';
            categorySoloDiscount = ecartMenuSeul(catRes.solo_discount_price);
            categoryDefaultType = String(catRes.default_type || 'menu').toLowerCase().trim();
          }
        }

        if (!categoryFromCache && !categoryIsMenu && catName) {
          let catQuery = supabase
            .from('categories')
            .select('is_menu, solo_discount_price, default_type')
            .ilike('name', catName.trim());
          if (activeRestoId) {
            catQuery = catQuery.eq('restaurant_id', activeRestoId);
          }
          const { data: catRes } = await catQuery.maybeSingle();
          
          if (catRes) {
            categoryIsMenu = catRes.is_menu === true || String(catRes.is_menu).toLowerCase() === 'true';
            categorySoloDiscount = ecartMenuSeul(catRes.solo_discount_price);
            categoryDefaultType = String(catRes.default_type || 'menu').toLowerCase().trim();
          } else {
            const { data: fallbackCat } = await supabase
              .from('categories')
              .select('is_menu, solo_discount_price, default_type')
              .ilike('name', catName.trim())
              .limit(1)
              .maybeSingle();
            if (fallbackCat) {
              categoryIsMenu = fallbackCat.is_menu === true || String(fallbackCat.is_menu).toLowerCase() === 'true';
              categorySoloDiscount = ecartMenuSeul(fallbackCat.solo_discount_price);
              categoryDefaultType = String(fallbackCat.default_type || 'menu').toLowerCase().trim();
            }
          }
        }

        if (!categoryIsMenu && (product?.is_menu || product?.category_is_menu)) {
          categoryIsMenu = true;
        }

        const isExplicitSolo = product?.isSolo === true || product?.is_solo === true || /\bseul\b/i.test(product?.name || '');
        const isDefaultSolo = categoryDefaultType === 'solo' || String(product?.default_type).toLowerCase().trim() === 'solo';
        const effectiveDefType: 'menu' | 'solo' = isDefaultSolo ? 'solo' : 'menu';

        const shouldBeSolo = initialSelections?.isSolo !== undefined
          ? Boolean(initialSelections.isSolo)
          : (product?.isSolo !== undefined ? Boolean(product.isSolo) : (isExplicitSolo || isDefaultSolo));

        if (isMounted) {
          setIsCategoryMenu(categoryIsMenu);
          isCategoryMenuRef.current = categoryIsMenu;
          setSoloDiscount(categorySoloDiscount);
          soloDiscountRef.current = categorySoloDiscount;
          setDefaultType(effectiveDefType);
          defaultTypeRef.current = effectiveDefType;
          setIsSoloMode(shouldBeSolo);
          isSoloModeRef.current = shouldBeSolo;
          etaitSeulRef.current = shouldBeSolo;
        }

        const [baseRes, subProdRes, ingRes] = snap ? [
          { data: snapshotRules(snap, realProductId) },
          { data: snapshotProductSubGroups(snap, realProductId) },
          { data: snapshotIngredients(snap, realProductId) },
        ] as any[] : await Promise.all([
          supabase
            .from('product_option_groups')
            .select(`id, min_choices, max_choices, step_order, free_choices_count, is_menu, option_groups (id, name, allow_multiple, free_choices_count, is_menu, hide_if_solo, target_category_name, target_subcategory_id, product_overrides, excluded_product_ids, option_group_links ( sort_order, options ( id, name, price, image_url, is_available, description ) ))`)
            .eq('product_id', realProductId)
            .order('step_order'),
          supabase
            .from('sub_option_groups')
            .select(`id, name, min_choices, max_choices, free_choices_count, sort_order, option_id, product_id, import_product_id, is_menu, sub_option_choices ( id, name, price, is_available, sort_order )`)
            .or(`product_id.eq.${realProductId},and(restaurant_id.eq.${activeRestoId},import_product_id.not.is.null)`),
          realProductId ? supabase
            .from('product_ingredients')
            .select(`*, global_ingredients ( id, name, image_url, is_available )`)
            .eq('product_id', realProductId) : Promise.resolve({ data: [] })
        ]);
        // Lecture ratée : sans ce contrôle, le produit partait au ticket sans ses options
        if (baseRes.error || subProdRes.error || ingRes.error) throw (baseRes.error || subProdRes.error || ingRes.error);

        let formattedBaseSteps: StepData[] = [];
        const optionIds = new Set<string>();

        if (baseRes.data && baseRes.data.length > 0) {
          formattedBaseSteps = await Promise.all(baseRes.data.map(async (rule: any) => {
            const groupName = rule.option_groups?.name || 'Options';
            const groupGroupId = rule.option_groups?.id;
            const isMenuGroup = rule.is_menu === true || rule.option_groups?.is_menu === true;
            const isHideIfSolo = rule.option_groups?.hide_if_solo === true;

            const rawExcluded = rule.option_groups?.excluded_product_ids;
            const excludedProductIds = parseExcludedProductIds(rawExcluded);

            const rawLinks = rule.option_groups?.option_group_links || [];
            const sortedLinks = rawLinks.sort((a: any, b: any) => (a.sort_order || 0) - (b.sort_order || 0));
            
            const validOptions: CustomizationOption[] = sortedLinks
              .map((link: any) => link.options)
              .filter((opt: any) => {
                if (!opt || opt.is_available === false) return false;
                const optIdStr = cleanId(opt.id);
                if (optIdStr && excludedProductIds.has(optIdStr)) return false;
                if (opt.product_id && excludedProductIds.has(cleanId(opt.product_id))) return false;
                if (opt.original_product_id && excludedProductIds.has(cleanId(opt.original_product_id))) return false;
                return true;
              })
              .map((opt: any, idx: number) => {
                 optionIds.add(String(opt.id));
                 return { 
                   id: opt.id, 
                   name: opt.name, 
                   price: opt.price || 0, 
                   sort_order: sortedLinks[idx]?.sort_order || 0, 
                   image: opt.image_url || '', 
                   description: opt.description || '', 
                   group_name: groupName, 
                   option_group_name: groupName, 
                   groupName: groupName, 
                   option_group_id: groupGroupId, 
                   is_menu: isMenuGroup, 
                   hide_if_solo: isHideIfSolo 
                 };
              });

            let dynamicOptions: CustomizationOption[] = [];
            const targetSubcatId = rule.option_groups?.target_subcategory_id;
            const targetCatName = rule.option_groups?.target_category_name;
            const overrides = rule.option_groups?.product_overrides || {};

            let fetchedProds: any[] = [];

            if (snap) {
              fetchedProds = snapshotGroupProducts(snap, targetSubcatId, targetCatName);
            } else if (targetSubcatId) {
              const { data: dynProds, error: dynErr } = await supabase
                .from('product')
                .select('id, name, price, image, description, is_available, sort_order')
                .eq('subcategory_id', targetSubcatId)
                .eq('restaurant_id', activeRestoId)
                .eq('is_available', true)
                .order('sort_order', { ascending: true, nullsFirst: false })
                .order('name', { ascending: true });

              if (dynErr) throw dynErr;
              if (dynProds) fetchedProds = dynProds;
            } else if (targetCatName) {
              const { data: dynProds, error: dynErr } = await supabase
                .from('product')
                .select('id, name, price, image, description, is_available, sort_order')
                .ilike('category', targetCatName.trim())
                .eq('restaurant_id', activeRestoId)
                .eq('is_available', true)
                .order('sort_order', { ascending: true, nullsFirst: false })
                .order('name', { ascending: true });

              if (dynErr) throw dynErr;
              if (dynProds) fetchedProds = dynProds;
            }

            if (fetchedProds.length > 0) {
              dynamicOptions = fetchedProds
                .filter((p: any) => {
                  if (!p || p.is_available === false) return false;
                  const pIdStr = cleanId(p.id);
                  if (excludedProductIds.has(pIdStr)) return false;
                  return true;
                })
                .map((p: any, idx: number) => {
                  optionIds.add(String(p.id));
                  const entry = overrides[String(p.id)];
                  const customSortOrder = (typeof entry === 'object' && entry?.sort_order !== undefined && entry?.sort_order !== '') 
                    ? Number(entry.sort_order) 
                    : (p.sort_order ?? idx);

                  const finalPrice = prixProduitEnOption(entry, p);

                  return {
                    id: `dyn_${p.id}`,
                    name: p.name,
                    price: finalPrice,
                    sort_order: Number(customSortOrder),
                    image: p.image || '',
                    description: p.description || '',
                    is_dynamic: true,
                    original_product_id: p.id,
                    group_name: groupName,
                    option_group_name: groupName,
                    groupName: groupName,
                    option_group_id: groupGroupId,
                    is_menu: isMenuGroup,
                    hide_if_solo: isHideIfSolo
                  };
                });
            }

            const allOptionsForStep = [...validOptions];
            dynamicOptions.forEach(dynOpt => {
              if (!allOptionsForStep.some(o => o.name.toLowerCase() === dynOpt.name.toLowerCase())) {
                allOptionsForStep.push(dynOpt);
              }
            });

            allOptionsForStep.sort((a, b) => {
              const orderA = a.sort_order ?? 0;
              const orderB = b.sort_order ?? 0;
              if (orderA !== orderB) return orderA - orderB;
              return (a.name || '').localeCompare(b.name || '');
            });

            const finalFreeChoices = choixOfferts(rule.free_choices_count, rule.option_groups?.free_choices_count);

            const maxChoices = rule.max_choices != null ? Number(rule.max_choices) : 1;

            return { 
              id: `base_${rule.id}`, 
              min_choices: rule.min_choices != null ? Number(rule.min_choices) : 0, 
              max_choices: maxChoices, 
              step_order: rule.step_order, 
              group_name: groupName, 
              allow_multiple: rule.option_groups?.allow_multiple === true || maxChoices > 1, 
              free_choices_count: finalFreeChoices,
              options: allOptionsForStep,
              option_group_id: groupGroupId,
              is_menu: isMenuGroup,
              hide_if_solo: isHideIfSolo
            };
          }));

          formattedBaseSteps = formattedBaseSteps.filter(step => step.options.length > 0);
        }

        let subGroupsData: any[] = subProdRes.data || [];

        const optArray = Array.from(optionIds).map(cleanId).filter(Boolean);
        if (optArray.length > 0 && snap) {
            subGroupsData = [...subGroupsData, ...snapshotOptionSubGroups(snap, optArray)];
        } else if (optArray.length > 0) {
            const { data: sgOpt, error: sgErr } = await supabase
              .from('sub_option_groups')
              .select(`id, name, min_choices, max_choices, free_choices_count, sort_order, option_id, product_id, import_product_id, is_menu, sub_option_choices ( id, name, price, is_available, sort_order )`)
              .in('option_id', optArray);
            if (sgErr) throw sgErr;
            if (sgOpt) subGroupsData = [...subGroupsData, ...sgOpt];
        }

        // Rupture globale OU propre à ce restaurant (product_ingredients.is_available)
        const validIngredients = (ingRes.data || [])
          .filter((row: any) => row.is_available !== false)
          .map((row: any) => row.global_ingredients)
          .filter((ing: any) => ing && ing.is_available !== false);

        const finalProdGroups = subGroupsData.filter(g => String(g.product_id) === String(realProductId) || String(g.product_id) === String(product.id));
        const hasValidSubGroups = finalProdGroups.some(g => formatSubGroup(g).options.length > 0);

        if (formattedBaseSteps.length === 0 && !hasValidSubGroups && validIngredients.length === 0) {
            if (isMounted && !submittedRef.current) { 
               submittedRef.current = true;
               // Ligne déjà vendue dont les options ne sont plus à la carte : laissée telle quelle
               if (!venduRef.current) onAddToCartRef.current(product, []); 
               onCloseRef.current(); 
            }
            return;
        }

        if (isMounted) {
          setIngredients(validIngredients);
          stepsApplied = true;

          // Ligne déjà vendue : un choix en rupture ou retiré de la carte reste proposé sur cette ligne,
          // sinon il disparaîtrait du ticket (et son prix avec) sans que personne ne l'ait enlevé
          const factures = unParUn(extractAllChoicesFromSource(venduRef.current?.options || []))
            .filter((o: any) => o && typeof o === 'object' && o.isSans !== true && o.is_sans !== true && !/^sans\s+/i.test(o.name || ''));
          const perdus: string[] = [];
          factures.forEach((o: any) => {
            const connu = (l: any[]) => l.some((x: any) => cleChoix(x) === cleChoix(o) || normalizeStr(x.name) === normalizeStr(o.name)
              || (x.original_product_id && String(x.original_product_id) === cleanId(o.id)));
            if (formattedBaseSteps.some(st => connu(st.options)) || subGroupsData.some(g => connu(formatSubGroup(g).options))) return;
            const etape = formattedBaseSteps.find(st => memeGroupe(st, o));
            const rang = etape ? -1 : subGroupsData.findIndex(g => memeGroupe(formatSubGroup(g), o));
            if (etape) {
              etape.options = [...etape.options, { id: o.id, name: o.name, price: prixOption(o), group_name: etape.group_name, option_group_id: etape.option_group_id } as any];
            } else if (rang >= 0) {
              const g = subGroupsData[rang];
              subGroupsData = subGroupsData.map((x, i) => i === rang
                ? { ...g, sub_option_choices: [...(g.sub_option_choices || []), { id: o.id, name: o.name, price: prixOption(o), sort_order: 9999 }] } : x);
            } else perdus.push(o.name);
          });
          if (perdus.length > 0) toast.error(`Plus à la carte : ${perdus.join(', ')}`);
          setBaseSteps(formattedBaseSteps);
          setAllSubGroups(subGroupsData);

          const allStepsToMatch = [
            ...formattedBaseSteps,
            ...subGroupsData.map(g => formatSubGroup(g))
          ];

          // 🟢 1. Sélection d'UNE SEULE source d'options (évite de tripler les tableaux tout en gardant les vrais doublons comme 2x SLIDER BBQ BACON)
          const singleSource =
            (Array.isArray(initialSelections) && initialSelections.length > 0 ? initialSelections : null) ||
            (Array.isArray(initialSelections?.options) && initialSelections.options.length > 0 ? initialSelections.options : null) ||
            (Array.isArray(initialSelections?.flatOptions) && initialSelections.flatOptions.length > 0 ? initialSelections.flatOptions : null) ||
            (initialSelections?.rawSelections && Object.keys(initialSelections.rawSelections).length > 0 ? initialSelections.rawSelections : null) ||
            (Array.isArray(product?.options) && product.options.length > 0 ? product.options : null) ||
            (Array.isArray(product?.flatOptions) && product.flatOptions.length > 0 ? product.flatOptions : null) ||
            (Array.isArray(product?.selectedSubOptions) && product.selectedSubOptions.length > 0 ? product.selectedSubOptions : null) ||
            (product?.rawSelections && Object.keys(product.rawSelections).length > 0 ? product.rawSelections : null) ||
            (Array.isArray(product?.product?.options) && product.product.options.length > 0 ? product.product.options : null) ||
            [];

          const flatCandidates = unParUn(extractAllChoicesFromSource(singleSource));
          const reconstructed: Record<string, CustomizationOption[]> = {};

          flatCandidates.forEach(cand => {
            if (!cand) return;
            const isSans = typeof cand === 'object' && (cand.isSans === true || cand.is_sans === true || /^sans\s+/i.test(cand.name || ''));
            if (isSans) return;

            const candId = typeof cand === 'object' ? (cand.id ?? cand.option_id ?? cand.product_id) : cand;
            const candCleanId = cleanId(candId);
            const candName = typeof cand === 'object' ? normalizeStr(cand.name || cand.option_name || '') : '';
            const candGroupId = typeof cand === 'object' ? (cand.option_group_id ?? cand.group_id ?? cand.groupId) : undefined;
            const candGroupName = typeof cand === 'object' ? normalizeStr(cand.groupName || cand.group_name || cand.option_group_name || '') : '';

            // Tri pour prioriser l'étape la plus cohérente qui a encore de la place disponible
            const sortedSteps = [...allStepsToMatch].sort((a, b) => {
              const matchA = (candGroupId !== undefined && String(a.option_group_id) === String(candGroupId)) || (candGroupName && normalizeStr(a.group_name) === candGroupName) ? 2 : 0;
              const matchB = (candGroupId !== undefined && String(b.option_group_id) === String(candGroupId)) || (candGroupName && normalizeStr(b.group_name) === candGroupName) ? 2 : 0;
              if (matchA !== matchB) return matchB - matchA;

              const roomA = (reconstructed[a.id]?.length || 0) < (a.max_choices || 1) ? 1 : 0;
              const roomB = (reconstructed[b.id]?.length || 0) < (b.max_choices || 1) ? 1 : 0;
              return roomB - roomA;
            });

            for (const step of sortedSteps) {
              const matched = step.options.find(o => {
                const oCleanId = cleanId(o.id);
                const oName = normalizeStr(o.name || '');

                if (candCleanId && (oCleanId === candCleanId || String(o.id) === String(candId))) return true;
                if (o.original_product_id && candCleanId && String(o.original_product_id) === candCleanId) return true;
                if (typeof cand === 'object' && cand.original_product_id && oCleanId && String(cand.original_product_id) === oCleanId) return true;
                if (oName && candName && oName === candName) return true;
                return false;
              });

              if (matched) {
                if (!reconstructed[step.id]) reconstructed[step.id] = [];
                const max = step.max_choices || 1;
                const currentList = reconstructed[step.id];
                const alreadySelected = currentList.some(s => cleanId(s.id) === cleanId(matched.id));
                const canAddDuplicate = step.allow_multiple || max > 1;

                // 🟢 2. Autorise les choix identiques multiples (ex: 2x SLIDER BBQ BACON, 2x PINKY MAISON)
                if (currentList.length < max && (!alreadySelected || canAddDuplicate)) {
                  currentList.push({ ...matched });
                  break;
                }
              }
            }
          });

          if (shouldBeSolo) {
            allStepsToMatch.forEach(step => {
              if (isStepHiddenInSolo(step)) {
                delete reconstructed[step.id];
              }
            });
          }

          // Prix déjà facturé de chaque choix, rangé par étape (même groupe d'abord)
          const reste = [...factures];
          const vendus: Record<string, ChoixFacture[]> = {};
          allStepsToMatch.forEach(step => (reconstructed[step.id] || []).forEach(sel => {
            const meme = (o: any) => cleChoix(o) === cleChoix(sel) || normalizeStr(o.name) === normalizeStr(sel.name);
            let i = reste.findIndex(o => meme(o) && memeGroupe(step, o));
            if (i < 0) i = reste.findIndex(meme);
            if (i >= 0) (vendus[step.id] ||= []).push({ cle: cleChoix(sel), prix: prixOption(reste.splice(i, 1)[0]) });
          }));
          setChoixVendus(vendus);
          choixVendusRef.current = vendus;

          setStepSelections(reconstructed);

          // Reconstitution des ingrédients retirés
          const removedIds = new Set<number>();
          const removedSource = product?.removedIngredients || product?.product?.removedIngredients || initialSelections?.removedIngredients || [];
          if (Array.isArray(removedSource)) {
            removedSource.forEach((item: any) => {
              if (typeof item === 'number') removedIds.add(item);
              else if (typeof item === 'string' && !isNaN(Number(item))) removedIds.add(Number(item));
              else if (item && typeof item.id === 'number') removedIds.add(item.id);
            });
          }

          if (flatCandidates.length > 0 && validIngredients.length > 0) {
            flatCandidates.forEach((opt: any) => {
              if (!opt) return;
              const isSans = opt.isSans === true || opt.is_sans === true;
              const optName = String(opt.name || opt.option_name || '').trim();
              const startsWithSans = /^sans\s+/i.test(optName);

              if (isSans || startsWithSans) {
                const targetName = normalizeStr(optName.replace(/^sans\s+/i, ''));
                const matchedIng = validIngredients.find(ing => 
                  normalizeStr(ing.name) === targetName || 
                  String(ing.id) === cleanId(opt.id)
                );
                if (matchedIng) removedIds.add(matchedIng.id);
              }
            });
          }

          setRemovedIngredientIds(removedIds);
        }

      } catch (e) { 
        console.error("Erreur chargement options :", e);
        if (isMounted && !stepsApplied) setLoadError(true);
      } finally { 
        if (isMounted) setIsLoading(false); 
      }
    };

    fetchRulesAndOptions();

    return () => { isMounted = false; };
  }, [product?.id, initialSelections, reloadSeq]); 

  const handleToggleSoloMode = (soloState: boolean) => {
    // Récompense fidélité : seul ou menu est fixé par le palier
    if (product?.isReward === true) return;
    setIsSoloMode(soloState);
    isSoloModeRef.current = soloState;

    if (soloState) {
      setStepSelections(prev => {
        const nextState = { ...prev };
        baseSteps.forEach(step => {
          if (isStepHiddenInSolo(step)) delete nextState[step.id];
        });
        allSubGroups.forEach(sg => {
          if (isStepHiddenInSolo(sg)) delete nextState[`sub_${sg.id}`];
        });
        return nextState;
      });
      setCurrentStep(0);
    }
  };

  const activeSteps = useMemo(() => {
    const rawProductId = product?.product?.id ?? product?.id;
    const rawIdStr = String(rawProductId);
    const parsed = typeof rawProductId === 'number'
      ? rawProductId
      : (rawIdStr.startsWith('loaded-')
          ? parseInt(rawIdStr.split('-').pop() || '', 10)
          : parseInt(rawIdStr.split('-')[0], 10));
    const realProductId = !isNaN(parsed) ? parsed : rawProductId;

    const optionSteps: StepData[] = [];
    const prodGroups = allSubGroups.filter(g => String(g.product_id) === String(realProductId) || String(g.product_id) === String(product.id)).sort((a,b)=> (a.sort_order||0) - (b.sort_order||0));
    
    prodGroups.forEach(g => {
        if (isSoloMode && isStepHiddenInSolo(g)) return;
        const formatted = formatSubGroup(g);
        if (formatted.options.length > 0) optionSteps.push(formatted);
    });
    
    baseSteps.forEach(baseStep => {
        if (isSoloMode && isStepHiddenInSolo(baseStep)) return;
        if (baseStep.options.length > 0) optionSteps.push(baseStep);
    });

    optionSteps.sort((a, b) => (a.step_order || 0) - (b.step_order || 0));

    const steps: StepData[] = [];

    if (ingredients.length > 0) {
      steps.push({
        id: 'ingredients_step',
        min_choices: 0,
        max_choices: ingredients.length,
        step_order: -9999,
        group_name: 'Ingrédients',
        allow_multiple: true,
        options: [],
        isIngredientStep: true
      });
    }

    steps.push(...optionSteps);
    return steps;
  }, [baseSteps, allSubGroups, product?.id, product?.product?.id, formatSubGroup, ingredients, isSoloMode]);

  activeStepsRef.current = activeSteps;

  useEffect(() => {
    if (!hasInitializedStepRef.current && activeSteps.length > 0) {
      const firstOptIndex = activeSteps.findIndex(s => !s.isIngredientStep);
      if (firstOptIndex !== -1) {
        setCurrentStep(firstOptIndex);
        hasInitializedStepRef.current = true;
      }
    } else if (currentStep >= activeSteps.length && activeSteps.length > 0) {
      setCurrentStep(Math.max(0, activeSteps.length - 1));
    }
  }, [activeSteps, currentStep]);

  const lastOptionStepIndex = useMemo(() => {
    const optionSteps = activeSteps.filter(s => !s.isIngredientStep);
    if (optionSteps.length === 0) return 0;
    const lastId = optionSteps[optionSteps.length - 1].id;
    return activeSteps.findIndex(s => s.id === lastId);
  }, [activeSteps]);

  const firstIncompleteStepIndex = useMemo(() => {
    const parentOptionIds = new Set(allSubGroups.map(parentKeyOfGroup));

    for (let i = 0; i < activeSteps.length; i++) {
      const step = activeSteps[i];
      if (step.isIngredientStep) continue;
      if (isSoloMode && isStepHiddenInSolo(step)) continue;

      const sels = stepSelections[step.id] || [];
      if (sels.length < step.min_choices) {
        return i;
      }

      for (const opt of sels) {
        const cleanOptId = cleanId(opt.id); const optParentKey = parentKeyOfOption(opt);
        if (parentOptionIds.has(optParentKey)) {
          const childGroups = allSubGroups.filter(g => parentKeyOfGroup(g) === optParentKey);
          for (const cg of childGroups) {
            if (isSoloMode && isStepHiddenInSolo(cg)) continue;
            const min = cg.min_choices != null ? Number(cg.min_choices) : 0;
            const childSels = stepSelections[`sub_${cg.id}`] || [];
            if (childSels.length < min) return i;
          }
        }
      }
    }
    return -1;
  }, [activeSteps, stepSelections, allSubGroups, isSoloMode]);

  const canFinish = firstIncompleteStepIndex === -1;

  const toggleIngredient = useCallback((ingredientId: number) => {
    setRemovedIngredientIds(prev => {
      const next = new Set(prev);
      if (next.has(ingredientId)) next.delete(ingredientId);
      else next.add(ingredientId);
      return next;
    });
  }, []);

  const compileFinalOptionsAndSubmit = useCallback(() => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    clearTimeout(autoNextTimerRef.current);
    setIsProcessing(true);

    setTimeout(() => {
        const flatOrderedOptions: any[] = [];
        let absoluteOrder = 1;
        const parentOptionIds = new Set(allSubGroups.map(parentKeyOfGroup));

        const latestSelections = stepSelectionsRef.current;
        const currentSolo = isSoloModeRef.current;
        const currentCatMenu = isCategoryMenuRef.current;
        const currentDefType = defaultTypeRef.current;
        const currentDiscount = soloDiscountRef.current;

        activeStepsRef.current.forEach((step, stepIdx) => {
            if (step.isIngredientStep) return;
            if (currentSolo && isStepHiddenInSolo(step)) return;

            const sels = latestSelections[step.id] || [];
            const prixEtape = prixEtapeDe(step.id, sels, step.free_choices_count, choixVendusRef.current);

            sels.forEach((opt, optIndex) => {
                const finalOptPrice = prixEtape[optIndex];
                const childrenToPush: any[] = [];
                const cleanOptId = cleanId(opt.id); const optParentKey = parentKeyOfOption(opt);

                if (parentOptionIds.has(optParentKey)) {
                    const childGroups = allSubGroups.filter(g => parentKeyOfGroup(g) === optParentKey);
                    childGroups.forEach(cg => {
                        if (currentSolo && isStepHiddenInSolo(cg)) return;
                        const childSels = latestSelections[`sub_${cg.id}`] || [];
                        
                        const prixSousChoix = prixEtapeDe(`sub_${cg.id}`, childSels, cg.free_choices_count, choixVendusRef.current);

                        childSels.forEach((cOpt, cIndex) => {
                            const groupName = cOpt.group_name || cg.name || step.group_name;
                            childrenToPush.push({
                                id: cOpt.id, 
                                name: cOpt.name, 
                                option_name: cOpt.name, 
                                price: prixSousChoix[cIndex], 
                                step_order: stepIdx, 
                                sort_order: optIndex, 
                                group_name: groupName, 
                                option_group_name: groupName, 
                                groupName: groupName, 
                                option_group_id: cOpt.option_group_id || cg.id || step.option_group_id, 
                                isSubOption: true, _child: true, 
                                is_sub_option: true 
                            });
                        });
                    });
                }

                // L'option choisie est toujours gardée (nom + prix), ses sous-options suivent
                {
                    const groupName = opt.group_name || step.group_name || 'Options';
                    flatOrderedOptions.push({
                        id: opt.id, 
                        name: opt.name, 
                        option_name: opt.name, 
                        price: finalOptPrice, 
                        step_order: stepIdx, 
                        sort_order: optIndex, 
                        group_name: groupName, 
                        option_group_name: groupName, 
                        groupName: groupName, 
                        option_group_id: opt.option_group_id || step.option_group_id, 
                        _print_order: absoluteOrder++, 
                        isSubOption: step.isSubOption, 
                        is_sub_option: step.isSubOption 
                    });
                }

                childrenToPush.forEach(child => flatOrderedOptions.push({ ...child, _print_order: absoluteOrder++ }));
            });
        });

        const removedList = ingredients.filter(ing => removedIngredientIds.has(ing.id));
        const mergedOptions = mergeChildChoices(flatOrderedOptions);
        const optionsSignature = mergedOptions.map(o => `${o.id}${o.isSubOption ? '_sub' : ''}`).join('-');
        const removedSignature = removedList.map(i => `no_${i.id}`).join('-');
        const soloSignature = currentSolo ? 'solo' : 'menu';
        const cartItemId = `${product.id}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}-${optionsSignature}-${removedSignature}-${soloSignature}`;

        const finalOptionsToCart = mergedOptions.map(opt => ({
            ...opt,
            _fusionId: cartItemId 
        }));

        const finalName = formatProductName(product.name, currentSolo, currentCatMenu);
        const originalCatalogPrice = premierPrix(product.original_base_price, product.base_price, product.product?.price, product.price);
        // Récompense fidélité : le produit (seul ou menu) est offert, seules les options payantes restent dues
        const finalBasePrice = prixProduitChoisi(currentCatMenu, currentDefType, currentDiscount, currentSolo);

        const { options: _oldOpt, selectedOptions: _oldSelOpt, flatOptions: _oldFlatOpt, selectedSubOptions: _oldSubOpt, ...cleanProductBase } = product;

        const uniqueProduct = {
            ...cleanProductBase,
            name: finalName,
            price: finalBasePrice,
            base_price: finalBasePrice,
            original_base_price: originalCatalogPrice,
            isSolo: currentSolo,
            is_solo: currentSolo,
            isMenu: currentCatMenu ? !currentSolo : false,
            is_menu: currentCatMenu ? !currentSolo : false,
            cartItemId: cartItemId, 
            uniqueId: cartItemId, 
            uuid: cartItemId, 
            options: finalOptionsToCart,
            selectedOptions: finalOptionsToCart,
            flatOptions: finalOptionsToCart,
            selectedSubOptions: finalOptionsToCart,
            removedIngredients: removedList,
            rawSelections: latestSelections
        };

        const optionsPayload = finalOptionsToCart as any;
        optionsPayload.flatOptions = finalOptionsToCart;
        optionsPayload.rawSelections = latestSelections;
        optionsPayload.removedIngredients = removedList;
        optionsPayload.isSolo = currentSolo;
        optionsPayload.is_solo = currentSolo;
        optionsPayload.is_menu = currentCatMenu ? !currentSolo : false;

        onAddToCartRef.current(uniqueProduct, optionsPayload);
        
        setIsProcessing(false);
        onCloseRef.current();
    }, 0); // 0 : laisse juste passer le dernier rendu (dernier choix bien pris en compte), sans attente visible
  }, [isProcessing, allSubGroups, product, ingredients, removedIngredientIds]);

  const handleNextStep = useCallback(() => {
    if (currentStep >= lastOptionStepIndex) {
      if (canFinish) {
        compileFinalOptionsAndSubmit();
      } else if (firstIncompleteStepIndex !== -1) {
        setCurrentStep(firstIncompleteStepIndex);
      }
    } else {
      let nextIndex = currentStep + 1;
      while (nextIndex < activeSteps.length && activeSteps[nextIndex].isIngredientStep) {
        nextIndex++;
      }
      if (nextIndex >= activeSteps.length) {
        if (canFinish) {
          compileFinalOptionsAndSubmit();
        } else if (firstIncompleteStepIndex !== -1) {
          setCurrentStep(firstIncompleteStepIndex);
        }
      } else {
        setCurrentStep(nextIndex);
      }
    }
  }, [currentStep, lastOptionStepIndex, activeSteps, canFinish, firstIncompleteStepIndex, compileFinalOptionsAndSubmit]);

  const handleSkipStep = useCallback(() => {
    const stepData = activeStepsRef.current[currentStep];
    if (!stepData) return;
    const stepId = stepData.id;
    
    setStepSelections(prev => {
      const currentSels = prev[stepId] || [];
      const newState = { ...prev, [stepId]: [] };
      currentSels.forEach(opt => {
        const cgs = allSubGroups.filter(g => parentKeyOfGroup(g) === parentKeyOfOption(opt));
        cgs.forEach(cg => { newState[`sub_${cg.id}`] = []; });
      });
      return newState;
    }); 
    handleNextStep();
  }, [currentStep, handleNextStep, allSubGroups]);

  const handleRemoveOption = useCallback((option: CustomizationOption, e: React.MouseEvent) => {
    e.stopPropagation();
    const stepId = activeSteps[currentStep].id;
    const cleanOptId = cleanId(option.id); const optParentKey = parentKeyOfOption(option);
    
    setStepSelections(prev => {
        const currentSels = prev[stepId] || [];
        const indexToRemove = currentSels.map(o => cleanId(o.id)).lastIndexOf(cleanOptId);
        
        if (indexToRemove !== -1) {
            const newSels = [...currentSels];
            newSels.splice(indexToRemove, 1);
            const newState = { ...prev, [stepId]: newSels };
            
            if (!newSels.some(s => cleanId(s.id) === cleanOptId)) {
                const childGroups = allSubGroups.filter(g => parentKeyOfGroup(g) === optParentKey);
                childGroups.forEach(cg => { newState[`sub_${cg.id}`] = []; });
            }
            return newState;
        }
        return prev;
    });
  }, [currentStep, activeSteps, allSubGroups]);

  const toggleOption = useCallback((option: CustomizationOption) => {
    const stepData = activeSteps[currentStep];
    const stepId = stepData.id;
    const max = stepData.max_choices;
    const allowMultiple = stepData.allow_multiple || max > 1;
    const cleanOptId = cleanId(option.id); const optParentKey = parentKeyOfOption(option);
    
    setStepSelections(prev => {
        const currentSels = prev[stepId] || [];
        const occurrenceCount = currentSels.filter(s => cleanId(s.id) === cleanOptId || String(s.id) === String(option.id)).length;
        const isAlreadySelected = occurrenceCount > 0;
        
        const childGroups = allSubGroups.filter(g => parentKeyOfGroup(g) === optParentKey)
                                        .filter(g => formatSubGroup(g).options.length > 0)
                                        .sort((a,b)=> (a.sort_order||0) - (b.sort_order||0));

        if (childGroups.length > 0) {
            if (isAlreadySelected && max === 1) {
                const newState = { ...prev, [stepId]: currentSels.filter(s => cleanId(s.id) !== cleanOptId && String(s.id) !== String(option.id)) };
                childGroups.forEach(cg => { newState[`sub_${cg.id}`] = []; }); 
                return newState;
            } else {
                if (max > 1 && currentSels.length >= max && !isAlreadySelected) return prev;
                setTimeout(() => setBubbleOption({ parentItem: option, childGroups, baseStepId: stepId }), 0);
            }
            return prev;
        }

        let newSels = [...currentSels];
        let removedOptions = [];

        if (max === 1) {
          if (isAlreadySelected) {
              newSels = [];
              removedOptions.push(option);
          } else {
              removedOptions = [...currentSels]; 
              newSels = [option];
          }
        } else {
          if (allowMultiple) {
             if (currentSels.length < max) newSels.push(option);
          } else {
             if (isAlreadySelected) {
                 newSels = currentSels.filter(s => cleanId(s.id) !== cleanOptId && String(s.id) !== String(option.id));
                 removedOptions.push(option);
             } else if (currentSels.length < max) {
                 newSels.push(option);
             }
          }
        }

        const newState = { ...prev, [stepId]: newSels };
        removedOptions.forEach(removedOpt => {
            const cgs = allSubGroups.filter(g => parentKeyOfGroup(g) === parentKeyOfOption(removedOpt));
            cgs.forEach(cg => { newState[`sub_${cg.id}`] = []; });
        });

        if (newSels.length >= max && currentSels.length < max) {
           clearTimeout(autoNextTimerRef.current);
           autoNextTimerRef.current = setTimeout(() => {
             handleNextStep();
           }, 150);
        }

        return newState;
    });
  }, [currentStep, allSubGroups, activeSteps, handleNextStep, formatSubGroup]);

  const handleBubbleRemove = useCallback((stepId: string, choice: any, e: React.MouseEvent) => {
      e.stopPropagation();
      setStepSelections(prev => {
          const currentSels = prev[stepId] || [];
          const indexToRemove = currentSels.map(o => cleanId(o.id)).lastIndexOf(cleanId(choice.id));
          if (indexToRemove !== -1) {
              const newSels = [...currentSels];
              newSels.splice(indexToRemove, 1);
              return { ...prev, [stepId]: newSels };
          }
          return prev;
      });
  }, []);

  // Compteur de choix faits dans la fenêtre des sous-options (sert à la validation automatique)
  const [bubbleTick, setBubbleTick] = useState(0);

  const handleBubbleChoice = (stepId: string, choice: any, max: number, allowMultiple: boolean) => {
      setBubbleTick(t => t + 1);
      setStepSelections(prev => {
          const currentSels = prev[stepId] || [];
          const isAlreadySelected = currentSels.some(s => cleanId(s.id) === cleanId(choice.id));
          let newSels = [...currentSels];

          if (max === 1) {
              if (isAlreadySelected) newSels = [];
              else newSels = [choice];
          } else {
              if (allowMultiple) {
                  if (currentSels.length < max) newSels.push(choice);
              } else {
                  if (isAlreadySelected) newSels = currentSels.filter(s => cleanId(s.id) !== cleanId(choice.id));
                  else if (currentSels.length < max) newSels.push(choice);
              }
          }
          return { ...prev, [stepId]: newSels };
      });
  };

  const isBubbleValid = () => {
      if (!bubbleOption) return false;
      return bubbleOption.childGroups.every(group => {
          const sels = stepSelections[`sub_${group.id}`] || [];
          return sels.length >= (group.min_choices != null ? Number(group.min_choices) : 0);
      });
  };

  const validateBubble = () => {
      if (!bubbleOption || !isBubbleValid()) return;
      const { parentItem, baseStepId } = bubbleOption;
      const stepData = activeSteps.find(s => s.id === baseStepId);
      if (!stepData) return;

      const max = stepData.max_choices;

      setStepSelections(prev => {
          const currentSels = prev[baseStepId] || [];
          const isAlreadySelected = currentSels.some(s => cleanId(s.id) === cleanId(parentItem.id));
          let newSels = [...currentSels];
          let removedOptions = [];

          if (max === 1) {
              if (!isAlreadySelected) {
                  removedOptions = [...currentSels]; 
                  newSels = [parentItem];
              }
          } else {
              if (currentSels.length < max) newSels.push(parentItem);
          }

          const newState = { ...prev, [baseStepId]: newSels };
          removedOptions.forEach(removedOpt => {
              const childGroups = allSubGroups.filter(g => parentKeyOfGroup(g) === parentKeyOfOption(removedOpt));
              childGroups.forEach(cg => { newState[`sub_${cg.id}`] = []; });
          });

          // Option complète : on passe à l'étape suivante une fois la sélection enregistrée
          if (newSels.length >= max && currentSels.length < max) {
            pendingAdvanceRef.current = true;
          }
          
          return newState;
      });
      setBubbleOption(null);
  };

  // Passage à l'étape suivante après validation des sous-options : lancé APRÈS l'enregistrement
  // de la sélection, avec l'état à jour (sinon la dernière étape ne se validait pas)
  const pendingAdvanceRef = useRef(false);
  const handleNextStepRef = useRef(handleNextStep);
  handleNextStepRef.current = handleNextStep;
  useEffect(() => {
    if (!pendingAdvanceRef.current) return;
    const timer = setTimeout(() => {
      if (!pendingAdvanceRef.current) return;
      pendingAdvanceRef.current = false;
      handleNextStepRef.current();
    }, 200);
    return () => clearTimeout(timer);
  }, [stepSelections]);

  // Maximum atteint dans toutes les questions de la fenêtre : on valide et on passe à la suite
  useEffect(() => {
    if (!bubbleTick || !bubbleOption) return;
    const allAtMax = bubbleOption.childGroups.every((group: any) => {
      const max = Number(group.max_choices) || 1;
      return (stepSelections[`sub_${group.id}`] || []).length >= max;
    });
    if (!allAtMax) return;
    const timer = setTimeout(() => validateBubble(), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubbleTick]);

  const total = useMemo(() => {
    const basePrice = prixProduitChoisi(isCategoryMenu, defaultType, soloDiscount, isSoloMode);
    
    // Mêmes règles que l'ajout au ticket : le prix affiché est le prix facturé
    const montants: number[] = [basePrice];
    activeSteps.forEach((step) => {
        if (step.isIngredientStep) return;
        const sels = stepSelections[step.id] || [];
        montants.push(...prixEtapeDe(step.id, sels, step.free_choices_count, choixVendus));
        sels.forEach((opt) => {
            allSubGroups.filter(g => parentKeyOfGroup(g) === parentKeyOfOption(opt)).forEach(cg => {
                if (isSoloMode && isStepHiddenInSolo(cg)) return;
                montants.push(...prixEtapeDe(`sub_${cg.id}`, stepSelections[`sub_${cg.id}`] || [], cg.free_choices_count, choixVendus));
            });
        });
    });
    return somme(montants);
  }, [product.price, product.base_price, product.original_base_price, stepSelections, allSubGroups, activeSteps, isSoloMode, isCategoryMenu, defaultType, soloDiscount, choixVendus]);

  // Chargement terminé mais aucune étape à afficher et pas de choix Seul / Menu possible
  // (ex. erreur réseau) : on referme proprement au lieu de rester ouvert « invisible »,
  // sinon un nouvel appui sur le même produit ne faisait plus rien.
  const nothingToShow = !isLoading && !loadError && activeSteps.length === 0 && !isCategoryMenu;
  useEffect(() => {
    if (nothingToShow) onCloseRef.current();
  }, [nothingToShow]);

  if (isLoading || nothingToShow) return null;

  // Lecture des options ratée : rien n'est ajouté au ticket, la caissière réessaie ou annule
  if (loadError) {
    return createPortal(
      <div className="fixed inset-0 z-[99999] bg-black/80 backdrop-blur-md flex items-center justify-center font-helvetica p-4 select-none">
        <div className="bg-white rounded-3xl shadow-2xl w-full max-w-[560px] p-8 flex flex-col gap-7">
          <div className="text-center">
            <h2 className="text-2xl font-black text-secondary">Options indisponibles</h2>
            <p className="text-gray-500 font-bold text-base mt-2 break-words">{product?.name}</p>
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={onClose} className="flex-1 bg-red-500 text-white font-black py-4 rounded-xl active:scale-95 transition-transform cursor-pointer">
              Annuler
            </button>
            <button type="button" onClick={() => setReloadSeq(n => n + 1)} className="flex-[2] bg-[#04B855] text-white font-black py-4 rounded-xl shadow-lg active:scale-95 transition-transform cursor-pointer">
              Réessayer
            </button>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  // Produit « Seul / Menu » dont toutes les options sont réservées au menu (ex. riz, salades
  // en « Seul » par défaut) : il n'y a aucune étape en Seul, mais la fenêtre doit quand même
  // s'afficher pour choisir Seul ou Menu et valider.
  if (activeSteps.length === 0) {
    const soloName = formatProductName(product.name, isSoloMode, isCategoryMenu);
    return createPortal(
      <div className="fixed inset-0 z-[99999] bg-black/80 backdrop-blur-md flex items-center justify-center font-helvetica p-4 select-none">
        <div className="bg-white rounded-3xl shadow-2xl w-full max-w-[560px] p-8 flex flex-col gap-7">
          <h2 className="text-2xl font-black text-secondary uppercase tracking-widest text-center">{soloName}</h2>
          <div className="flex bg-gray-100 p-1.5 rounded-2xl border border-gray-200">
            <button
              type="button"
              onClick={() => handleToggleSoloMode(true)}
              className={`flex-1 py-5 rounded-xl font-black text-lg uppercase tracking-wider transition-all cursor-pointer ${isSoloMode ? 'bg-amber-500 text-white shadow-md' : 'text-gray-600'}`}
            >
              Seul
            </button>
            <button
              type="button"
              onClick={() => handleToggleSoloMode(false)}
              className={`flex-1 py-5 rounded-xl font-black text-lg uppercase tracking-wider transition-all cursor-pointer ${!isSoloMode ? 'bg-[#04B855] text-white shadow-md' : 'text-gray-600'}`}
            >
              Menu
            </button>
          </div>
          <div className="text-center">
            <p className="text-gray-400 font-bold text-xs uppercase">Total Produit</p>
            <p className="text-4xl font-black text-primary">{total.toFixed(2)} €</p>
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={onClose} className="flex-1 bg-red-500 text-white font-black py-4 rounded-xl uppercase tracking-wider active:scale-95 transition-transform cursor-pointer">
              Annuler
            </button>
            <button type="button" onClick={() => compileFinalOptionsAndSubmit()} className="flex-[2] bg-[#04B855] text-white font-black py-4 rounded-xl uppercase tracking-wider shadow-lg active:scale-95 transition-transform cursor-pointer">
              Valider
            </button>
          </div>
        </div>
      </div>,
      document.body
    );
  }

  if (!activeSteps[currentStep]) return null;

  const stepData = activeSteps[currentStep];
  const currentSels = stepSelections[stepData.id] || [];
  
  const canProceed = stepData.isIngredientStep 
    ? true 
    : (currentSels.length >= stepData.min_choices && currentSels.length <= stepData.max_choices);

  const isFinalAction = currentStep >= lastOptionStepIndex;
  const isButtonEnabled = isFinalAction ? canFinish : canProceed;

  const paidSelectionCount = currentSels.filter(s => (s.price || 0) > 0).length;
  const isNextChoiceFree = paidSelectionCount < (stepData.free_choices_count || 0);

  const displayName = formatProductName(product.name, isSoloMode, isCategoryMenu);

  return createPortal(
    <div className="fixed inset-0 z-[99999] bg-black/80 backdrop-blur-md flex items-center justify-center font-helvetica p-4">
      <div className="bg-[#F3F4F6] w-full h-full flex flex-col overflow-hidden select-none">
        
        {/* Header */}
        <div className="bg-white border-b border-gray-200 shadow-sm p-4 flex-shrink-0 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 xl:gap-6 min-w-0">
            <button onClick={onClose} className="bg-red-500 text-white font-black px-6 py-3.5 rounded-xl uppercase tracking-wider active:scale-95 transition-transform text-sm cursor-pointer">
              Annuler
            </button>
            <HelpButton section="commande" className="w-12 h-12 rounded-xl bg-gray-100 text-gray-500 text-[20px] font-black flex items-center justify-center hover:bg-gray-200 active:scale-95 transition-transform cursor-pointer flex-shrink-0" />
            <div className="h-10 w-px bg-gray-200"></div>

            <h2 className="text-lg xl:text-2xl font-black text-secondary uppercase tracking-wider xl:tracking-widest leading-tight flex items-center gap-4 min-w-0">
              <span className="min-w-0 line-clamp-2">Options : {displayName}</span>
              {!stepData.isIngredientStep && (stepData.free_choices_count ?? 0) > 0 && (
                  <span className="text-sm text-white font-bold bg-[#04B855] px-3 py-1.5 rounded-lg shadow-sm tracking-normal whitespace-nowrap">
                      {stepData.free_choices_count === 1 ? '1er choix offert' : `${stepData.free_choices_count} choix offerts`}
                  </span>
              )}
            </h2>
          </div>

          <div className="flex items-center gap-4 xl:gap-6 flex-shrink-0">
             <div className="text-right whitespace-nowrap">
                <p className="text-gray-400 font-bold text-xs uppercase">Total Produit</p>
                <p className="text-2xl xl:text-3xl font-black text-primary">{total.toFixed(2)} €</p>
             </div>

             <div className="flex items-center gap-3">
                {isCategoryMenu && (
                  <div className="flex bg-gray-100 p-1 rounded-xl border border-gray-200">
                    <button
                      type="button"
                      onClick={() => handleToggleSoloMode(true)}
                      className={`px-5 py-3 rounded-lg font-black text-sm uppercase tracking-wider transition-all cursor-pointer ${
                        isSoloMode
                          ? 'bg-amber-500 text-white shadow-md'
                          : 'text-gray-600 hover:text-secondary'
                      }`}
                    >
                      Seul
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleSoloMode(false)}
                      className={`px-5 py-3 rounded-lg font-black text-sm uppercase tracking-wider transition-all cursor-pointer ${
                        !isSoloMode
                          ? 'bg-[#04B855] text-white shadow-md'
                          : 'text-gray-600 hover:text-secondary'
                      }`}
                    >
                      Menu
                    </button>
                  </div>
                )}

                <button
                  disabled={!canFinish}
                  onClick={() => { if (canFinish) compileFinalOptionsAndSubmit(); }}
                  className={`px-6 py-3.5 rounded-xl font-black text-base uppercase tracking-wider transition-all active:scale-95 cursor-pointer ${
                    canFinish
                      ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-600/20'
                      : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                  }`}
                  title={canFinish ? "Valider immédiatement le produit" : "Remplissez tous les choix obligatoires pour terminer"}
                >
                  Terminer
                </button>

                <button 
                  disabled={!isButtonEnabled}
                  onClick={() => { if (isButtonEnabled) handleNextStep(); }}
                  className={`px-8 py-3.5 rounded-xl font-black text-base uppercase tracking-wider shadow-lg transition-all active:scale-95 cursor-pointer ${
                    isButtonEnabled ? 'bg-[#04B855] text-white shadow-[#04B855]/20' : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                  }`}
                >
                  {isFinalAction ? 'Valider' : 'Suivant ➔'}
                </button>
             </div>
          </div>
        </div>

        {/* Barre d'onglets */}
        <div className="bg-white border-b border-gray-200 p-4 flex gap-3 overflow-x-auto no-scrollbar">
            {activeSteps.map((s, i) => {
                const sels = stepSelections[s.id] || [];
                
                let isMissingRequired = !s.isIngredientStep && sels.length < s.min_choices;
                if (!isMissingRequired && !s.isIngredientStep) {
                  const parentOptionIds = new Set(allSubGroups.map(parentKeyOfGroup));
                  for (const opt of sels) {
                    const cleanOptId = cleanId(opt.id); const optParentKey = parentKeyOfOption(opt);
                    if (parentOptionIds.has(optParentKey)) {
                      const childGroups = allSubGroups.filter(g => parentKeyOfGroup(g) === optParentKey);
                      for (const cg of childGroups) {
                        if (isSoloMode && isStepHiddenInSolo(cg)) continue;
                        const min = cg.min_choices != null ? Number(cg.min_choices) : 0;
                        const childSels = stepSelections[`sub_${cg.id}`] || [];
                        if (childSels.length < min) {
                          isMissingRequired = true;
                          break;
                        }
                      }
                    }
                    if (isMissingRequired) break;
                  }
                }

                const countText = s.isIngredientStep 
                  ? (removedIngredientIds.size > 0 ? `${removedIngredientIds.size} retiré(s)` : 'Tous inclus')
                  : `${sels.length} / ${s.max_choices}`;

                return (
                  <button
                      key={s.id}
                      onClick={() => setCurrentStep(i)}
                      className={`h-[60px] px-8 rounded-xl font-black text-sm uppercase tracking-wide transition-all border-4 flex flex-col items-center justify-center min-w-[200px] cursor-pointer ${
                          currentStep === i
                          ? 'bg-secondary text-white border-secondary shadow-md'
                          : isMissingRequired
                          ? 'bg-amber-50 text-amber-800 border-amber-300 hover:border-amber-400'
                          : 'bg-gray-50 text-secondary border-gray-100'
                      }`}
                  >
                      <span className="flex items-center gap-1">
                        <span>{s.group_name}</span>
                        {isMissingRequired && <span className="text-amber-600 font-black text-xs">*</span>}
                      </span>
                      <span className="text-[10px] opacity-70">
                          {countText} {s.min_choices > 0 && `(min ${s.min_choices})`}
                      </span>
                  </button>
                );
            })}
        </div>

        {/* Contenu principal */}
        <div className="flex-1 p-6 overflow-y-auto custom-scrollbar">
          {stepData.isIngredientStep ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between bg-primary/10 border border-primary/20 p-4 rounded-xl">
                <p className="text-sm font-bold text-secondary uppercase tracking-wider">
                  Cliquez sur un ingrédient pour le retirer de votre préparation
                </p>
                <span className="text-xs font-bold text-primary bg-white px-3 py-1 rounded-full border border-primary/20">
                  {removedIngredientIds.size > 0 ? `${removedIngredientIds.size} ingrédient(s) retiré(s)` : 'Tous les ingrédients sont inclus'}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-4 content-start">
                {ingredients.map(ing => {
                  const isRemoved = removedIngredientIds.has(ing.id);

                  return (
                    <div
                      key={ing.id}
                      onClick={() => toggleIngredient(ing.id)}
                      className={`w-full h-[100px] rounded-xl border-[3px] flex flex-col justify-between p-3 select-none transition-all duration-75 relative cursor-pointer ${
                        isRemoved
                          ? 'bg-red-50 border-red-400 shadow-md scale-[0.98]'
                          : 'bg-white border-gray-100 shadow-sm hover:border-gray-300'
                      }`}
                    >
                      <div className={`absolute -top-2 -right-2 w-6 h-6 rounded-full flex items-center justify-center font-black text-xs shadow-md border-2 border-white z-10 ${
                        isRemoved ? 'bg-red-500 text-white' : 'bg-green-500 text-white'
                      }`}>
                        {isRemoved ? '✕' : '✓'}
                      </div>

                      <div className="flex items-center gap-2">
                        {ing.image_url && (
                          <img src={ing.image_url} alt={ing.name} className="w-8 h-8 object-contain shrink-0" />
                        )}
                        <h3 className={`text-[16px] font-bold leading-tight line-clamp-2 ${isRemoved ? 'text-red-600 line-through' : 'text-gray-800'}`}>
                          {ing.name}
                        </h3>
                      </div>

                      <div className="flex items-end justify-end w-full">
                        <span className={`text-[11px] font-bold uppercase ${isRemoved ? 'text-red-500 font-black' : 'text-gray-400'}`}>
                          {isRemoved ? 'Retiré' : 'Inclus'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-4 content-start">
              {stepData.min_choices === 0 && (
                <div 
                  onClick={handleSkipStep}
                  className={`w-full h-[100px] rounded-xl border-[3px] flex flex-col justify-center items-center p-3 select-none transition-all duration-75 relative cursor-pointer group ${
                    currentSels.length === 0
                      ? 'bg-red-50 border-red-400 shadow-md scale-[0.98]'
                      : 'bg-white border-gray-100 hover:border-red-300 hover:bg-red-50/30 shadow-sm'
                  }`}
                >
                  {currentSels.length === 0 && (
                    <div className="absolute -top-2 -right-2 bg-red-500 text-white w-6 h-6 rounded-full flex items-center justify-center font-black text-xs shadow-md border-2 border-white z-10">
                      ✓
                    </div>
                  )}
                  <svg className={`w-8 h-8 mb-1 transition-transform group-hover:scale-110 ${currentSels.length === 0 ? 'text-red-500' : 'text-gray-400 group-hover:text-red-400'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                  <h3 className={`text-[14px] font-black uppercase tracking-widest ${currentSels.length === 0 ? 'text-red-500' : 'text-gray-500 group-hover:text-red-500'}`}>
                    Non merci
                  </h3>
                </div>
              )}

              {stepData.options.map(opt => {
                const occurrences = currentSels.filter(o => {
                  if (String(o.id) === String(opt.id)) return true;
                  if (cleanId(o.id) === cleanId(opt.id)) return true;
                  if (o.original_product_id && (String(o.original_product_id) === cleanId(opt.id) || String(o.original_product_id) === String(opt.original_product_id))) return true;
                  if (opt.original_product_id && (String(opt.original_product_id) === cleanId(o.id))) return true;
                  if (o.name && opt.name && normalizeStr(o.name) === normalizeStr(opt.name)) return true;
                  return false;
                });

                const qty = occurrences.length;
                const isSel = qty > 0;
                const effectiveOptPrice = isSel ? occurrences[0].price : opt.price;
                let displayPrice = effectiveOptPrice;
                if (effectiveOptPrice === 0 || (!isSel && isNextChoiceFree)) displayPrice = 0;

                return (
                  <div 
                    key={opt.id} 
                    className={`w-full h-[100px] rounded-xl border-[3px] flex flex-col justify-between p-3 select-none transition-all duration-75 relative ${
                      isSel
                        ? 'bg-primary/5 border-primary shadow-md scale-[0.98]'
                        : 'bg-white border-gray-100 shadow-sm cursor-pointer hover:border-gray-300'
                    }`} 
                    onClick={() => toggleOption(opt)}
                  >
                    {isSel && (
                      <>
                        <div className="absolute -top-2 -right-2 bg-primary text-white w-6 h-6 rounded-full flex items-center justify-center font-black text-xs shadow-md border-2 border-white z-10">
                          {qty > 1 ? `${qty}x` : '✓'}
                        </div>
                        <button 
                          onClick={(e) => handleRemoveOption(opt, e)} 
                          className="absolute -top-2 -left-2 bg-red-500 text-white w-6 h-6 rounded-full flex items-center justify-center font-black text-lg shadow-md border-2 border-white z-20 hover:bg-red-600 transition-transform active:scale-90 cursor-pointer"
                        >
                          −
                        </button>
                      </>
                    )}
                    <h3 className={`text-[16px] font-bold leading-tight line-clamp-2 ${isSel ? 'text-primary' : 'text-gray-800'}`}>
                      {opt.name}
                    </h3>
                    <div className="flex items-end justify-end w-full">
                      {displayPrice > 0 ? (
                        <span className="text-[18px] font-black tracking-tight text-primary">+{displayPrice.toFixed(2)} €</span>
                      ) : (
                        <span className="text-[12px] font-bold text-gray-300 uppercase">Inclus</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bulle d'options secondaires */}
      {bubbleOption && (
        <div className="fixed inset-0 z-[999999] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" onClick={() => setBubbleOption(null)}>
          <div 
            className="bg-white rounded-3xl shadow-2xl max-w-xl w-full max-h-[85vh] overflow-hidden flex flex-col relative animate-in fade-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <h3 className="text-2xl font-black text-secondary tracking-tight">Personnaliser : {bubbleOption.parentItem.name}</h3>
              <button onClick={() => setBubbleOption(null)} className="bg-gray-200 hover:bg-gray-300 rounded-full p-2 text-gray-600 transition-colors cursor-pointer">
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="3"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12"></path></svg>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-8 custom-scrollbar">
              {bubbleOption.childGroups.map(group => {
                  const stepId = `sub_${group.id}`;
                  const max = group.max_choices != null ? Number(group.max_choices) : 1;
                  const min = group.min_choices != null ? Number(group.min_choices) : 0;
                  const allowMultipleSub = max > 1; 
                  const choices = group.sub_option_choices.filter((c: any) => c.is_available !== false).sort((a: any, b: any) => a.sort_order - b.sort_order);
                  const currentSubSels = stepSelections[stepId] || [];

                  const paidSubSelsCount = currentSubSels.filter(s => (s.price || 0) > 0).length;
                  const isSubNextChoiceFree = paidSubSelsCount < (group.free_choices_count || 0);

                  return (
                      <div key={group.id} className="space-y-4">
                          <div className="flex items-center justify-between">
                              <h4 className="text-lg font-bold text-secondary uppercase tracking-widest">{group.name} {min > 0 && <span className="text-red-500 text-sm">*</span>}</h4>
                              <span className="text-xs font-bold text-gray-500 bg-gray-100 px-3 py-1.5 rounded-full uppercase tracking-wider">
                                  {currentSubSels.length} / {max}
                              </span>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                              {min === 0 && (
                                  <div
                                      onClick={() => setStepSelections(prev => ({ ...prev, [stepId]: [] }))}
                                      className={`flex flex-col justify-center items-center p-4 rounded-xl border-[3px] cursor-pointer transition-all min-h-[80px] relative group ${
                                        currentSubSels.length === 0 
                                        ? 'border-red-400 bg-red-50 shadow-sm' 
                                        : 'border-gray-100 bg-white hover:border-red-300 hover:bg-red-50/30'
                                      }`}
                                  >
                                      {currentSubSels.length === 0 && (
                                          <div className="absolute -top-2 -right-2 bg-red-500 text-white w-5 h-5 rounded-full flex items-center justify-center font-black text-[10px] shadow-sm border border-white z-10">
                                              ✓
                                          </div>
                                      )}
                                      <svg className={`w-6 h-6 mb-1 transition-transform group-hover:scale-110 ${currentSubSels.length === 0 ? 'text-red-500' : 'text-gray-400 group-hover:text-red-400'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                                          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                      </svg>
                                      <span className={`font-black text-xs uppercase tracking-wider ${currentSubSels.length === 0 ? 'text-red-500' : 'text-gray-500 group-hover:text-red-500'}`}>
                                        Non merci
                                      </span>
                                  </div>
                              )}

                              {choices.map((choice: any) => {
                                  const occurrences = currentSubSels.filter(s => {
                                    if (String(s.id) === String(choice.id)) return true;
                                    if (cleanId(s.id) === cleanId(choice.id)) return true;
                                    if (s.name && choice.name && normalizeStr(s.name) === normalizeStr(choice.name)) return true;
                                    return false;
                                  });
                                  const qty = occurrences.length;
                                  const isSelected = qty > 0;
                                  let effectiveChoicePrice = choice.price;
                                  if (choice.price === 0 || isSubNextChoiceFree) effectiveChoicePrice = 0;

                                  return (
                                      <div
                                          key={choice.id}
                                          onClick={() => handleBubbleChoice(stepId, choice, max, allowMultipleSub)}
                                          className={`flex flex-col justify-center p-4 rounded-xl border-[3px] cursor-pointer transition-all min-h-[80px] relative ${isSelected ? 'border-primary bg-primary/5 shadow-sm' : 'border-gray-100 bg-white hover:border-gray-300'}`}
                                      >
                                          {isSelected && (
                                            <>
                                              <div className="absolute -top-2 -right-2 bg-primary text-white w-5 h-5 rounded-full flex items-center justify-center font-black text-[10px] shadow-sm border border-white z-10">
                                                {qty > 1 ? `${qty}x` : '✓'}
                                              </div>
                                              <button 
                                                onClick={(e) => handleBubbleRemove(stepId, choice, e)} 
                                                className="absolute -top-2 -left-2 bg-red-500 text-white w-5 h-5 rounded-full flex items-center justify-center font-black text-[12px] shadow-sm border border-white z-20 hover:bg-red-600 transition-transform active:scale-90 cursor-pointer"
                                              >
                                                −
                                              </button>
                                            </>
                                          )}
                                          <span className={`font-bold text-md leading-tight ${isSelected ? 'text-primary' : 'text-gray-700'}`}>{choice.name}</span>
                                          {effectiveChoicePrice > 0 ? (
                                            <span className="text-sm font-black text-primary mt-1">+{effectiveChoicePrice.toFixed(2)}€</span>
                                          ) : (
                                            <span className="text-[10px] font-bold text-gray-400 uppercase mt-1">Inclus</span>
                                          )}
                                      </div>
                                  );
                              })}
                          </div>
                      </div>
                  );
              })}
            </div>

            <div className="p-6 border-t border-gray-100 bg-white">
                <button
                    disabled={!isBubbleValid()}
                    onClick={validateBubble}
                    className={`w-full py-5 rounded-2xl text-xl font-black uppercase tracking-wide transition-all shadow-lg cursor-pointer ${isBubbleValid() ? 'bg-[#04B855] text-white hover:bg-[#039349]' : 'bg-gray-100 text-gray-400 cursor-not-allowed shadow-none'}`}
                >
                    Valider ce choix
                </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
};

export default OptionsModal;