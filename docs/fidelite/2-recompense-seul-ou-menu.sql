-- Fidélité : une récompense peut être le produit seul ou le menu (catégories « Seul / Menu »)
-- Petite table (produits offerts), verrou limité à 3 s. Retour arrière : 2-RETOUR.sql
begin;
set local lock_timeout = '3s';

-- seul (par défaut, comme avant) ou menu
alter table public.loyalty_reward_product
  add column if not exists formule text not null default 'seul'
  constraint loyalty_reward_product_formule_check check (formule in ('seul', 'menu'));

-- Un même produit peut être offert seul ET en menu sur le même palier
alter table public.loyalty_reward_product drop constraint if exists loyalty_reward_product_tier_id_product_id_key;
create unique index if not exists loyalty_reward_product_tier_produit_formule
  on public.loyalty_reward_product (tier_id, product_id, formule);

commit;
