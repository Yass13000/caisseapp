-- Paliers 150, 200, 250 dans les 4 Regal Food's + tout le contenu de Malpassé recopié ailleurs.
-- Ajout uniquement : rien n'est supprimé.
begin;
set local lock_timeout = '3s';

-- 1. La base accepte aussi 250
alter table public.loyalty_reward_tier drop constraint if exists loyalty_reward_tier_threshold_valid;
alter table public.loyalty_reward_tier add constraint loyalty_reward_tier_threshold_valid
  check (threshold_points = any (array[40, 80, 120, 150, 200, 250]));

-- 2. Paliers manquants
insert into public.loyalty_reward_tier (threshold_points, label, active, restaurant_id)
select s.seuil, s.nom, true, r
from unnest(franchise_group_ids('87cd809a-0130-4ae2-84c9-2077f871a46d')) r
cross join (values (40,'Palier Bronze'),(80,'Palier Argent'),(120,'Palier Or'),
                   (150,'Palier Platine'),(200,'Palier Diamant'),(250,'Palier Légende')) s(seuil, nom)
where not exists (select 1 from public.loyalty_reward_tier t where t.restaurant_id = r and t.threshold_points = s.seuil);

-- 3. Contenu de Malpassé recopié dans les autres magasins
insert into public.loyalty_reward_product (tier_id, product_id, variant_id, restaurant_id, sort_order, formule)
select tc.id, pc, public.fidelite_variante_equivalente(rp.variant_id, pc), r, rp.sort_order, rp.formule
from public.loyalty_reward_product rp
join public.loyalty_reward_tier ts on ts.id = rp.tier_id and ts.restaurant_id = '87cd809a-0130-4ae2-84c9-2077f871a46d'
cross join unnest(franchise_group_ids('87cd809a-0130-4ae2-84c9-2077f871a46d')) r
join public.loyalty_reward_tier tc on tc.restaurant_id = r and tc.threshold_points = ts.threshold_points
cross join lateral (select public.fidelite_produit_equivalent(rp.product_id, r) pc) m
where r <> '87cd809a-0130-4ae2-84c9-2077f871a46d'
  and pc is not null
  and (rp.variant_id is null or public.fidelite_variante_equivalente(rp.variant_id, pc) is not null)
  and not exists (select 1 from public.loyalty_reward_product x where x.tier_id = tc.id and x.product_id = pc and x.formule = rp.formule);

commit;
