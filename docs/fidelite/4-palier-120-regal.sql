-- Palier 120 dans les 4 Regal Food's : Steak seul + Tex-Mex à 3,50 € en taille 6.
-- Ajout uniquement : rien n'est supprimé ni modifié.
begin;
set local lock_timeout = '3s';

insert into public.loyalty_reward_tier (threshold_points, label, active, restaurant_id)
select 120, 'Palier Or', true, r.id
from public.restaurants r
where r.restaurant_name in ('Regal Food''s Martigues','Regal Food''s Capelette','Regal Food''s La Viste','Regal Food''s Malpassé')
  and not exists (select 1 from public.loyalty_reward_tier t where t.restaurant_id = r.id and t.threshold_points = 120);

with paliers as (
  select t.id tier_id, t.restaurant_id
  from public.loyalty_reward_tier t join public.restaurants r on r.id = t.restaurant_id
  where t.threshold_points = 120
    and r.restaurant_name in ('Regal Food''s Martigues','Regal Food''s Capelette','Regal Food''s La Viste','Regal Food''s Malpassé')
), choix as (
  select pa.tier_id, pa.restaurant_id, p.id product_id, null::uuid variant_id, 1 sort_order
  from paliers pa join public.product p on p.restaurant_id = pa.restaurant_id and p.name = 'Steak'
  union all
  select pa.tier_id, pa.restaurant_id, p.id, v.id,
         1 + array_position(array['Nuggets','Wings','Mozza Sticks','Bouchées camembert','Jalapenos'], p.name)
  from paliers pa
  join public.product p on p.restaurant_id = pa.restaurant_id
   and p.name in ('Nuggets','Wings','Mozza Sticks','Bouchées camembert','Jalapenos')
   and p.category ilike '%tex%'
  join public.product_variants v on v.product_id = p.id and trim(v.variant_name) = '6'
)
insert into public.loyalty_reward_product (tier_id, product_id, variant_id, restaurant_id, sort_order, formule)
select c.tier_id, c.product_id, c.variant_id, c.restaurant_id, c.sort_order, 'seul'
from choix c
where not exists (select 1 from public.loyalty_reward_product x
                  where x.tier_id = c.tier_id and x.product_id = c.product_id and x.formule = 'seul');

commit;
