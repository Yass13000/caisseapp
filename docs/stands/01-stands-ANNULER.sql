-- Annule 01-stands.sql : remet les règles d'accès d'origine et retire tout ce qui concerne les stands.
-- Les commandes déjà encaissées par un autre restaurant du stand restent où elles sont
-- (voir public.stand_encaissements avant de supprimer la table si on veut les remettre).

begin;

do $$
declare
  r record;
begin
  for r in select * from public.stand_sauvegarde_regles loop
    if r.schema_name = 'public' and r.policy_name = 'secu_store' then
      execute format('alter policy secu_store on public.orders using (%s)', r.qual);
    elsif r.schema_name = 'public' and r.policy_name = 'secu_store_upd' then
      execute format('alter policy secu_store_upd on public.orders using (%s) with check (%s)', r.qual, r.with_check);
    elsif r.schema_name = 'realtime' and r.policy_name = 'diffusion_commandes_lecture' then
      execute format('alter policy diffusion_commandes_lecture on realtime.messages using (%s)', r.qual);
    end if;
  end loop;
end $$;

drop trigger if exists trg_orders_stand_numero on public.orders;
drop function if exists public.stand_numero_commande();
drop function if exists public.stand_encaisser(bigint, uuid, jsonb);
drop function if exists public.stand_du_restaurant(uuid);
drop function if exists public.stand_ids_visibles();

drop table if exists public.stand_order_counters;
drop table if exists public.stand_restaurants;
drop table if exists public.stands;
drop table if exists public.stand_sauvegarde_regles;
-- public.stand_encaissements est gardée volontairement (trace) : la supprimer à la main si besoin.

commit;
