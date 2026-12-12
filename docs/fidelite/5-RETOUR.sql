-- Retour arrière : les magasins redeviennent indépendants (aucune donnée touchée)
begin;
set local lock_timeout = '3s';
drop trigger if exists zz_fidelite_sync_palier on public.loyalty_reward_tier;
drop trigger if exists zz_fidelite_sync_recompense on public.loyalty_reward_product;
drop function if exists public.fidelite_sync_palier();
drop function if exists public.fidelite_sync_recompense();
drop function if exists public.fidelite_produit_equivalent(bigint, uuid);
drop function if exists public.fidelite_variante_equivalente(uuid, bigint);
commit;
