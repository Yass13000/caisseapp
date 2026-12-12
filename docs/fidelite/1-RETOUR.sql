-- Retour arrière de 1-corriger-fidelite.sql : remet les fonctions, déclencheurs et l'index d'avant.
-- Les colonnes ajoutées (kind, store_id, order_id…) restent : elles ne gênent pas l'ancien fonctionnement.
begin;

set local lock_timeout = '3s';
drop trigger if exists zz_fidelite_points_ajout on public.orders;
drop trigger if exists zz_fidelite_points_maj on public.orders;
drop trigger if exists zz_fidelite_apres_ajout on public.orders;
drop trigger if exists zz_fidelite_apres_maj on public.orders;
drop trigger if exists aa_fidelite_historique_avant on public.loyalty_redemption;
drop trigger if exists zz_fidelite_historique on public.loyalty_points;
drop trigger if exists aa_fidelite_ligne on public.loyalty_points;
drop policy if exists loy_red_select_gerant on public.loyalty_redemption;
drop function if exists public.spend_loyalty_points(uuid, integer, uuid, text, bigint);
drop function if exists public.spend_loyalty_points_interne(uuid, integer, uuid, text, bigint);
drop function if exists public.fidelite_tableau(uuid, boolean, timestamptz, timestamptz);

-- Fonctions d'avant (handle_loyalty_on_order_delete, handle_loyalty_on_payment, franchise_points_on_payment)
do $$
declare s record;
begin
  for s in select definition from secu_sauvegarde.fidelite_20261210 where nom like 'fn:%' loop
    execute s.definition;
  end loop;
end $$;

-- Déclencheurs de crédit d'avant
do $$
declare s record;
begin
  for s in select definition from secu_sauvegarde.fidelite_20261210 where nom like 'trg:%' loop
    execute s.definition;
  end loop;
end $$;

-- L'index « un seul gain par commande » (idx_loyalty_points_order_gain) est gardé : l'ancien index
-- refuserait les restitutions reliées à une commande, et il protège déjà des doubles crédits.


commit;
