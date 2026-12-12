-- Retour arrière de 2-recompense-seul-ou-menu.sql (les menus offerts sont retirés des paliers)
begin;
set local lock_timeout = '3s';
delete from public.loyalty_reward_product where formule = 'menu';
drop index if exists public.loyalty_reward_product_tier_produit_formule;
alter table public.loyalty_reward_product add constraint loyalty_reward_product_tier_id_product_id_key unique (tier_id, product_id);
alter table public.loyalty_reward_product drop column if exists formule;
commit;
