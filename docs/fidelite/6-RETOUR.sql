-- Retour aux anciennes règles (tout gérant peut modifier). La recopie corrigée est gardée.
begin;
set local lock_timeout = '3s';
drop policy if exists loy_tier_insert_admin on public.loyalty_reward_tier;
drop policy if exists loy_tier_update_admin on public.loyalty_reward_tier;
drop policy if exists loy_tier_delete_admin on public.loyalty_reward_tier;
drop policy if exists loy_tprod_insert_admin on public.loyalty_reward_product;
drop policy if exists loy_tprod_update_admin on public.loyalty_reward_product;
drop policy if exists loy_tprod_delete_admin on public.loyalty_reward_product;
create policy loy_tier_insert_admin on public.loyalty_reward_tier for insert to authenticated with check (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
create policy loy_tier_update_admin on public.loyalty_reward_tier for update to authenticated using (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin')) with check (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
create policy loy_tier_delete_admin on public.loyalty_reward_tier for delete to authenticated using (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
create policy loy_tprod_insert_admin on public.loyalty_reward_product for insert to authenticated with check (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
create policy loy_tprod_update_admin on public.loyalty_reward_product for update to authenticated using (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin')) with check (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
create policy loy_tprod_delete_admin on public.loyalty_reward_product for delete to authenticated using (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
drop function if exists public.fidelite_peut_modifier(uuid);
commit;
