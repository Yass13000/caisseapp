// @ts-nocheck
// Client fidèle à la caisse : retrouvé par son code (6 chiffres) ou son téléphone, sur tous les magasins
// de la franchise. La base crédite elle-même les points à l'encaissement (2 points par euro payé) ;
// la caisse rattache seulement le client à la vente et débite les récompenses, reliées à la commande.
import { prixTaille } from './prix';
import { toast } from 'sonner';
import { supabase } from './supabaseClient';
import { getLoyaltyScope, getUserLoyaltyBalance } from './loyaltyPoints';

export interface LoyaltyClient {
  id: string;
  name: string;
  phone: string;
  code: string;
  points: number;
}

export interface RewardChoice {
  tierId: number;
  points: number;
  label: string;
  products: { id: number; name: string; price: number; image_url?: string | null; variantId?: string | null; variantName?: string | null; formule?: 'seul' | 'menu'; solo?: boolean }[];
}

const digits = (s: string) => String(s || '').replace(/\D/g, '');

/** retry : la recherche n'a pas pu se faire (réseau) ; ce n'est ni « introuvable » ni « 0 point » */
const UNREADABLE = { error: 'Recherche impossible', retry: true };

/** Code fidélité (6 chiffres) ou téléphone (9 chiffres ou plus) */
export const findLoyaltyClient = async (query: string, restoId: string): Promise<{ client?: LoyaltyClient; error?: string; retry?: boolean }> => {
  const q = digits(query);
  if (q.length !== 6 && q.length < 9) return { error: 'Code ou téléphone incomplet' };
  const { group, account, degraded } = await getLoyaltyScope(restoId);
  // Franchise non lue : chercher dans ce seul magasin donnerait « introuvable » ou un solde partiel
  if (degraded) return UNREADABLE;
  const ids = group.length ? group : [restoId];

  let req = supabase.from('profiles').select('id, customer_name, phone, loyalty_code, restaurant_id, blocked').in('restaurant_id', ids);
  if (q.length === 6) req = req.eq('loyalty_code', q);
  else req = req.ilike('phone', `%${q.slice(-9)}`);
  const { data, error } = await req.limit(20);
  if (error) return { ...UNREADABLE, error: typeof navigator !== 'undefined' && navigator.onLine === false ? "Pas d'internet" : UNREADABLE.error };
  const rows = (data || []).filter((r: any) => r?.id);
  if (rows.length === 0) return { error: 'Client introuvable' };
  const ids2 = [...new Set(rows.map((r: any) => r.id))];
  if (ids2.length > 1) return { error: 'Plusieurs clients : utilisez le code' };
  if (rows.some((r: any) => r.blocked === true)) return { error: 'Compte bloqué' };

  // Fiche du compte (restaurant principal) en priorité, pour le nom et le code affichés
  const main = rows.find((r: any) => r.restaurant_id === account) || rows[0];
  let points = 0;
  try {
    points = await getUserLoyaltyBalance(main.id, restoId, true);
  } catch {
    return { error: 'Solde indisponible', retry: true };
  }
  return {
    client: {
      id: main.id,
      name: main.customer_name || 'Client',
      phone: main.phone || '',
      code: main.loyalty_code || '',
      points,
    },
  };
};

/**
 * Fiche du client sur CE magasin : la base l'exige pour relier la commande au compte
 * (contrainte commandes → fiches). Copiée depuis sa fiche principale si besoin.
 */
export const ensureStoreProfile = async (userId: string, restoId: string): Promise<boolean> => {
  const { data: local, error } = await supabase.from('profiles').select('id').eq('id', userId).eq('restaurant_id', restoId).maybeSingle();
  if (error) return false;
  if (local) return true;
  const { data: source } = await supabase
    .from('profiles').select('email, customer_name, phone, address, blocked, marketing_consent')
    .eq('id', userId).order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (!source) return false;
  const { error: copyErr } = await supabase.from('profiles').insert([{
    id: userId,
    restaurant_id: restoId,
    email: source.email || '',
    customer_name: source.customer_name || 'Client',
    phone: source.phone || '',
    address: source.address || '',
    loyalty_points: 0,
    loyalty_code: String(Math.floor(100000 + Math.random() * 900000)),
    role: 'client',
    blocked: source.blocked === true,
    marketing_consent: source.marketing_consent === true,
    updated_at: new Date().toISOString(),
  }]);
  if (!copyErr) return true;
  if (copyErr.code === '23505') return true;
  console.error('Fiche client du magasin non créée :', copyErr.message);
  return false;
};

/** Paliers actifs du magasin et leurs produits offerts */
export const loadRewardChoices = async (restoId: string): Promise<RewardChoice[]> => {
  const { data: tiers } = await supabase
    .from('loyalty_reward_tier').select('id, threshold_points, label, active')
    .eq('restaurant_id', restoId).order('threshold_points');
  const active = (tiers || []).filter((t: any) => t.active !== false);
  if (active.length === 0) return [];
  const [{ data: links }, { data: cats }] = await Promise.all([
    supabase
      .from('loyalty_reward_product')
      .select('*, product:product(*), variant:product_variants(id, variant_name, price)')
      .in('tier_id', active.map((t: any) => t.id))
      .order('sort_order', { ascending: true }),
    supabase.from('categories').select('name, is_menu').eq('restaurant_id', restoId),
  ]);
  // Catégories vendues seul ou en menu : « X seul » avec la photo du produit seul, ou « Menu X »
  const menuCats = new Set((cats || []).filter((c: any) => c.is_menu).map((c: any) => String(c.name || '').trim().toLowerCase()));
  const look = (l: any) => {
    const p = l.product;
    const isMenuCat = menuCats.has(String(p.category || '').trim().toLowerCase());
    const base = String(p.name || '').replace(/^Menu\s+/i, '').replace(/\s+seul$/i, '').trim();
    const name = l.formule === 'menu' ? `Menu ${base}` : isMenuCat ? `${base} seul` : p.name;
    const image = l.formule !== 'menu' && isMenuCat ? (p.solo_image_url || p.image || p.image_url) : (p.image || p.image_url);
    return { name, image, solo: l.formule !== 'menu' && isMenuCat };
  };
  return active.map((t: any) => ({
    tierId: Number(t.id),
    points: Number(t.threshold_points) || 0,
    label: t.label || `${t.threshold_points} points`,
    products: (links || [])
      .filter((l: any) => Number(l.tier_id) === Number(t.id) && l.product && l.product.is_available !== false)
      .map((l: any) => ({
        id: Number(l.product.id),
        name: l.variant?.variant_name ? `${look(l).name} (${l.variant.variant_name})` : look(l).name,
        price: prixTaille(l.variant, l.product),
        image_url: look(l).image || null,
        solo: look(l).solo,
        variantId: l.variant_id || null,
        variantName: l.variant?.variant_name || null,
        formule: (l.formule === 'menu' ? 'menu' : 'seul') as 'menu' | 'seul',
      })),
  })).filter((t) => t.products.length > 0);
};

/** Ligne de panier « récompense » : produit offert, palier et points notés sur la ligne */
export const buildRewardLine = (choice: RewardChoice, product: RewardChoice['products'][number]) => {
  const key = `reward-${choice.tierId}-${product.id}-${product.variantId || 'base'}-${Date.now()}`;
  return {
    id: key,
    cartKey: key,
    customKey: key,
    quantity: 1,
    isReward: true,
    rewardPoints: choice.points,
    tierId: choice.tierId,
    variant_id: product.variantId,
    variant_name: product.variantName,
    ...(product.solo ? { formule: 'seul', isSolo: true, is_solo: true } : {}),
    product: {
      id: product.id,
      name: product.name,
      price: 0,
      base_price: 0,
      image_url: product.image_url,
      isReward: true,
      variant_id: product.variantId,
    },
  };
};

export const rewardPointsInCart = (items: any[]): number =>
  (items || []).reduce((sum, it) => {
    const isReward = it?.isReward === true || it?.is_reward === true || it?.product?.isReward === true;
    return isReward ? sum + (Number(it.rewardPoints ?? it.reward_points) || 0) * (Number(it.quantity) || 1) : sum;
  }, 0);

// Le cadeau est déjà parti avec la vente : l'alerte reste à l'écran jusqu'à ce que le caissier la ferme
const warnNotDebited = (points: number, order: number | string, reason?: string) => {
  try {
    toast.error(`Commande ${order} : ${points} points non retirés`, {
      description: `${reason || 'Débit impossible'} · à retirer à la main`,
      duration: Infinity,
      position: 'bottom-left',
      action: { label: 'Vu', onClick: () => {} },
    });
  } catch { /* l'alerte ne doit jamais gêner la vente */ }
};

/**
 * Débit des récompenses d'une vente, relié à la commande (une seule fois par commande ;
 * l'historique des récompenses est écrit par la base). Renvoie une alerte à noter sur la commande, ou null.
 */
export const debitSaleRewards = async (userId: string, points: number, restoId: string, orderId: number | string, orderNumber?: string): Promise<string | null> => {
  if (!userId || points <= 0) return null;
  const { account } = await getLoyaltyScope(restoId);
  const base = {
    p_user_id: userId,
    p_points: points,
    p_restaurant_id: account || restoId,
    p_description: `Récompenses caisse #${orderNumber || orderId}`,
  };
  let { data, error } = await supabase.rpc('spend_loyalty_points', { ...base, p_order_id: Number(orderId) });
  // Base pas encore mise à jour : débit sans lien avec la commande (ancien appel)
  if (error && ['PGRST202', '42883'].includes((error as any).code)) {
    ({ data, error } = await supabase.rpc('spend_loyalty_points', base));
  }
  if (error || !data || data.success !== true) {
    console.error('Débit fidélité caisse impossible :', error?.message || data?.error);
    warnNotDebited(points, orderNumber || orderId, (data as any)?.error);
    return `[⚠️ POINTS FIDÉLITÉ NON DÉBITÉS (${points} pts) — à retirer manuellement]`;
  }
  // Commande déjà débitée (cadeaux ajoutés après coup) : la base n'en prend qu'un par commande
  if ((data as any).already === true) {
    warnNotDebited(points, orderNumber || orderId, 'Cadeau ajouté après coup');
    return `[⚠️ POINTS FIDÉLITÉ NON DÉBITÉS (${points} pts) : cadeaux ajoutés après coup — à retirer manuellement]`;
  }
  return null;
};
