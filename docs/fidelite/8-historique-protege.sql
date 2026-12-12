-- Historique des récompenses (loyalty_redemption) : fermer deux trous vus à l'audit du 12/12
-- 1. N'importe quel gérant (rôle admin) lisait et pouvait effacer l'historique de TOUS les restaurants
-- 2. Un client pouvait écrire de fausses lignes d'historique (fausse les chiffres du suivi)
-- L'historique est écrit par la base elle-même (déclencheur zz_fidelite_historique), aucune appli n'en a besoin.
-- Sans effet sur les points ni sur le service.

begin;
set local lock_timeout = '3s';

drop policy if exists loy_red_select_admin on public.loyalty_redemption;
drop policy if exists loy_red_delete_admin on public.loyalty_redemption;
drop policy if exists loy_red_insert_self on public.loyalty_redemption;

-- Gérant : seulement son restaurant (is_admin_of couvre aussi le super admin)
create policy loy_red_delete_gerant on public.loyalty_redemption
  for delete to authenticated using (is_admin_of(restaurant_id));

commit;

-- RETOUR
-- begin;
-- drop policy if exists loy_red_delete_gerant on public.loyalty_redemption;
-- create policy loy_red_select_admin on public.loyalty_redemption for select to authenticated
--   using (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
-- create policy loy_red_delete_admin on public.loyalty_redemption for delete to authenticated
--   using (exists (select 1 from profiles p where p.id = (select auth.uid()) and p.role = 'admin'));
-- create policy loy_red_insert_self on public.loyalty_redemption for insert to authenticated
--   with check (user_id = (select auth.uid()));
-- commit;
