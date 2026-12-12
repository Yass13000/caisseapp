-- Fidélité : correction des trous trouvés à l'audit du 10 décembre 2026 (voir AUDIT.md)
-- Une seule transaction. Retour arrière : 1-RETOUR.sql (restaure les fonctions sauvegardées ici).
-- À lancer HORS SERVICE. Sûreté :
--  - aucune erreur de fidélité ne peut bloquer une commande : chaque fonction de déclencheur
--    attrape ses erreurs (avertissement dans les journaux, la commande passe comme avant) ;
--  - verrous limités à 3 s : si la table des commandes est occupée, tout est annulé sans rien bloquer ;
--  - compatible avec les caisses, bornes et applis déjà installées (anciens appels inchangés).
--
--  1. Sauvegarde des fonctions et déclencheurs modifiés
--  2. Grand livre : nature du mouvement (gain, récompense, restitution, ajustement) et magasin réel
--  3. Points calculés par la base (2 points par euro payé), plus par l'appareil
--  4. Gain tenu à jour par la base : paiement, correction, annulation, remboursement
--  5. Récompenses rendues une seule fois : annulation (payée ou non) et suppression
--  6. Débit de la borne relié à la commande, historique des récompenses automatique
--  7. Historique des récompenses lisible par le gérant
--  8. Tableau de suivi : fidelite_tableau(restaurant, franchise, du, au)

begin;
set local lock_timeout = '3s';
set local statement_timeout = '60s';

-- ─── 1. Sauvegarde ──────────────────────────────────────────────────────────
create schema if not exists secu_sauvegarde;
create table if not exists secu_sauvegarde.fidelite_20261210 (nom text primary key, definition text not null, sauvegarde_le timestamptz default now());
insert into secu_sauvegarde.fidelite_20261210 (nom, definition)
select 'fn:' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', pg_get_functiondef(p.oid)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('handle_loyalty_on_order_delete', 'handle_loyalty_on_payment', 'franchise_points_on_payment')
on conflict (nom) do nothing;
insert into secu_sauvegarde.fidelite_20261210 (nom, definition)
select 'trg:' || t.tgname, pg_get_triggerdef(t.oid)
from pg_trigger t
where t.tgrelid = 'public.orders'::regclass and t.tgname in ('trigger_order_loyalty_payment', 'zz_franchise_points_on_payment')
on conflict (nom) do nothing;
insert into secu_sauvegarde.fidelite_20261210 (nom, definition)
select 'idx:idx_loyalty_points_order_earned', indexdef from pg_indexes where indexname = 'idx_loyalty_points_order_earned'
on conflict (nom) do nothing;

-- ─── 2. Grand livre ─────────────────────────────────────────────────────────
-- kind : gain (commande payée), recompense (points dépensés), restitution (points rendus), ajustement (autre)
-- store_id : magasin où le mouvement a eu lieu (restaurant_id reste le compte du client, inchangé pour les applis)
alter table public.loyalty_points add column if not exists kind text;
alter table public.loyalty_points add column if not exists store_id uuid;
alter table public.loyalty_redemption add column if not exists order_id bigint;
alter table public.loyalty_redemption add column if not exists product_name text;
alter table public.loyalty_redemption add column if not exists unit_price numeric;
alter table public.loyalty_redemption add column if not exists cancelled_at timestamptz;

create or replace function public.fidelite_ligne_avant()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind is null then
    new.kind := case
      when new.type = 'spent' then 'recompense'
      when new.description ilike 'restitution%' or new.description ilike 'remboursement%' then 'restitution'
      when new.order_id is not null then 'gain'
      else 'ajustement'
    end;
  end if;
  if new.store_id is null then
    new.store_id := coalesce((select o.restaurant_id from public.orders o where o.id = new.order_id), new.restaurant_id);
  end if;
  -- Annulation remboursée (pos_cancel_paid_order) : elle ajoute sa propre restitution, sans commande,
  -- juste après celle faite par zz_fidelite_apres. Même client, même libellé : on ne la garde pas deux fois.
  if new.kind = 'restitution' and new.order_id is null and exists (
       select 1 from public.loyalty_points x
       where x.user_id = new.user_id and x.kind = 'restitution' and x.description = new.description
         and x.created_at > now() - interval '5 minutes') then
    return null;
  end if;
  return new;
exception when others then
  raise warning 'fidelite_ligne_avant : %', sqlerrm;
  return new;
end $$;

drop trigger if exists aa_fidelite_ligne on public.loyalty_points;
create trigger aa_fidelite_ligne before insert on public.loyalty_points
  for each row execute function public.fidelite_ligne_avant();

-- Lignes existantes
update public.loyalty_points lp set
  kind = case
    when lp.type = 'spent' then 'recompense'
    when lp.description ilike 'restitution%' or lp.description ilike 'remboursement%' then 'restitution'
    when lp.order_id is not null then 'gain'
    else 'ajustement'
  end,
  store_id = coalesce((select o.restaurant_id from public.orders o where o.id = lp.order_id), lp.restaurant_id)
where lp.kind is null;

alter table public.loyalty_points drop constraint if exists loyalty_points_kind_check;
alter table public.loyalty_points add constraint loyalty_points_kind_check
  check (kind in ('gain', 'recompense', 'restitution', 'ajustement'));

-- Un seul gain par commande (les restitutions peuvent aussi être reliées à la commande)
drop index if exists public.idx_loyalty_points_order_earned;
create unique index idx_loyalty_points_order_gain on public.loyalty_points (order_id)
  where type = 'earned' and kind = 'gain' and order_id is not null;
create index if not exists idx_loyalty_points_store_date on public.loyalty_points (store_id, created_at);
create index if not exists idx_loyalty_redemption_order on public.loyalty_redemption (order_id);
create index if not exists idx_loyalty_redemption_resto_date on public.loyalty_redemption (restaurant_id, created_at);

-- ─── 3. Points calculés par la base ─────────────────────────────────────────
-- Règle unique : calculate_order_points(total payé) = 2 points par euro, client inscrit, fidélité active.
-- La valeur envoyée par l'appli ou la borne est ignorée.
create or replace function public.fidelite_points_commande()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.total_price is not distinct from old.total_price
     and new.user_id is not distinct from old.user_id
     and new.profile_id is not distinct from old.profile_id
     and new.points_earned is not distinct from old.points_earned then
    return new;
  end if;
  if coalesce(new.user_id, new.profile_id) is null
     or not coalesce((select r.enable_loyalty from public.restaurants r where r.id = new.restaurant_id), false) then
    new.points_earned := 0;
  else
    new.points_earned := public.calculate_order_points(greatest(0, coalesce(new.total_price, 0))::numeric);
  end if;
  return new;
exception when others then
  -- Jamais bloquant : la commande garde la valeur envoyée
  raise warning 'fidelite_points_commande %: %', new.id, sqlerrm;
  return new;
end $$;

drop trigger if exists zz_fidelite_points on public.orders;
drop trigger if exists zz_fidelite_points_ajout on public.orders;
drop trigger if exists zz_fidelite_points_maj on public.orders;
create trigger zz_fidelite_points_ajout before insert on public.orders
  for each row execute function public.fidelite_points_commande();
create trigger zz_fidelite_points_maj before update on public.orders
  for each row
  when (new.total_price is distinct from old.total_price
     or new.user_id is distinct from old.user_id
     or new.profile_id is distinct from old.profile_id
     or new.points_earned is distinct from old.points_earned)
  execute function public.fidelite_points_commande();

-- ─── 5. Restitution des récompenses (une seule fois par commande) ───────────
create or replace function public.fidelite_rendre_recompenses(p_order_id bigint, p_motif text)
returns integer language plpgsql security definer set search_path = public as $$
declare
  o public.orders;
  v_user uuid;
  v_pts int := 0;
begin
  select * into o from public.orders where id = p_order_id;
  if not found then return 0; end if;
  v_user := coalesce(o.user_id, o.profile_id);
  if v_user is null then return 0; end if;
  if exists (select 1 from public.loyalty_points where order_id = o.id and kind = 'restitution') then return 0; end if;

  -- Points réellement débités pour cette commande
  select coalesce(sum(points), 0) into v_pts from public.loyalty_points where order_id = o.id and type = 'spent';

  -- Ancienne borne : débit non relié, fait juste avant la commande
  if v_pts = 0 and o.order_origin = 'borne'
     and exists (select 1 from public.loyalty_points
                 where user_id = v_user and type = 'spent' and order_id is null
                   and created_at between o.created_at - interval '15 minutes' and o.created_at + interval '2 minutes') then
    select coalesce(sum(
      coalesce(nullif(e->>'rewardPoints', '')::int, nullif(e->>'reward_points', '')::int, nullif(e->>'points_cost', '')::int, 0)
      * coalesce(nullif(e->>'quantity', '')::int, 1)), 0)
    into v_pts
    from jsonb_array_elements(case when jsonb_typeof(o.order_details) = 'array' then o.order_details else '[]'::jsonb end) e
    where coalesce((e->>'isReward')::boolean, (e->>'is_reward')::boolean, false);
  end if;

  update public.loyalty_redemption set cancelled_at = now() where order_id = o.id and cancelled_at is null;
  if v_pts <= 0 then return 0; end if;

  insert into public.loyalty_points (user_id, restaurant_id, store_id, points, type, kind, order_id, description, created_at)
  values (v_user, public.franchise_account_id(o.restaurant_id), o.restaurant_id, v_pts, 'earned', 'restitution', o.id,
          'Restitution points (' || p_motif || ' commande #' || coalesce(o.order_number, o.id::text) || ')', now());
  return v_pts;
exception when others then
  raise warning 'fidelite_rendre_recompenses %: %', p_order_id, sqlerrm;
  return 0;
end $$;

-- ─── 4. Gain tenu à jour par la base ────────────────────────────────────────
-- Payée, non annulée, non remboursée, client inscrit : un gain égal à points_earned. Sinon : aucun gain.
create or replace function public.fidelite_apres_commande()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := coalesce(new.user_id, new.profile_id);
  v_should boolean;
  v_row record;
begin
  v_should := new.is_paid is true
    and coalesce(new.status, '') <> 'Annulée'
    and coalesce(new.payment_status, '') <> 'refunded'
    and v_user is not null
    and coalesce(new.points_earned, 0) > 0;

  select id, points, user_id into v_row
  from public.loyalty_points where order_id = new.id and type = 'earned' and kind = 'gain' limit 1;

  if v_should then
    if v_row.id is null then
      begin
        insert into public.loyalty_points (user_id, restaurant_id, store_id, points, type, kind, order_id, description, created_at)
        values (v_user, new.restaurant_id, new.restaurant_id, new.points_earned, 'earned', 'gain', new.id,
                'Points gagnés pour la commande #' || coalesce(new.order_number, ''), now());
      exception when unique_violation then null;
      end;
    elsif v_row.points <> new.points_earned or v_row.user_id <> v_user then
      update public.loyalty_points set points = new.points_earned, user_id = v_user where id = v_row.id;
    end if;
  elsif v_row.id is not null then
    delete from public.loyalty_points where id = v_row.id;
  end if;

  if tg_op = 'UPDATE' and new.status = 'Annulée' and old.status is distinct from 'Annulée' then
    perform public.fidelite_rendre_recompenses(new.id, 'annulation');
  end if;
  return null;
exception when others then
  -- Jamais bloquant : la commande est enregistrée, la fidélité est signalée dans les journaux
  raise warning 'fidelite_apres_commande %: %', new.id, sqlerrm;
  return null;
end $$;

drop trigger if exists trigger_order_loyalty_payment on public.orders;
drop trigger if exists zz_franchise_points_on_payment on public.orders;
drop trigger if exists zz_fidelite_apres on public.orders;
drop trigger if exists zz_fidelite_apres_ajout on public.orders;
drop trigger if exists zz_fidelite_apres_maj on public.orders;
create trigger zz_fidelite_apres_ajout after insert on public.orders
  for each row execute function public.fidelite_apres_commande();
create trigger zz_fidelite_apres_maj after update on public.orders
  for each row
  when (new.is_paid is distinct from old.is_paid
     or new.status is distinct from old.status
     or new.payment_status is distinct from old.payment_status
     or new.points_earned is distinct from old.points_earned
     or new.user_id is distinct from old.user_id
     or new.profile_id is distinct from old.profile_id)
  execute function public.fidelite_apres_commande();

-- Suppression : gain retiré, récompenses rendues une seule fois, historique gardé
create or replace function public.handle_loyalty_on_order_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    delete from public.loyalty_points where order_id = old.id and type = 'earned' and kind = 'gain';
    perform public.fidelite_rendre_recompenses(old.id, 'suppression');
  exception when others then
    raise warning 'handle_loyalty_on_order_delete %: %', old.id, sqlerrm;
  end;
  return old;
end $$;


-- ─── 6. Débit relié à la commande + historique des récompenses ──────────────
create or replace function public.fidelite_historique_recompenses(p_order_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare
  o public.orders;
  v_account uuid;
begin
  if exists (select 1 from public.loyalty_redemption where order_id = p_order_id) then return; end if;
  select * into o from public.orders where id = p_order_id;
  if not found or coalesce(o.user_id, o.profile_id) is null then return; end if;
  v_account := public.franchise_account_id(o.restaurant_id);
  insert into public.loyalty_redemption (user_id, product_id, tier_id, points_spent, restaurant_id, order_id, product_name, unit_price, created_at)
  select coalesce(o.user_id, o.profile_id), l.pid,
         (select t.id from public.loyalty_reward_tier t
          where t.restaurant_id in (o.restaurant_id, v_account) and t.threshold_points = l.pts
          order by (t.restaurant_id = o.restaurant_id) desc limit 1),
         l.pts * l.qty, o.restaurant_id, o.id, l.name, p.price, now()
  from (
    select substring(coalesce(e->>'product_id', e->'product'->>'id', e->>'id', '') from '^[0-9]+')::int pid,
           coalesce(nullif(e->>'rewardPoints', '')::int, nullif(e->>'reward_points', '')::int, nullif(e->>'points_cost', '')::int, 0) pts,
           coalesce(nullif(e->>'quantity', '')::int, 1) qty,
           coalesce(e->>'name', e->'product'->>'name') name
    from jsonb_array_elements(case when jsonb_typeof(o.order_details) = 'array' then o.order_details else '[]'::jsonb end) e
    where coalesce((e->>'isReward')::boolean, (e->>'is_reward')::boolean, false)
  ) l
  left join public.product p on p.id = l.pid
  where l.pts > 0;
exception when others then
  raise warning 'fidelite_historique_recompenses %: %', p_order_id, sqlerrm;
end $$;

create or replace function public.fidelite_ligne_apres()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.type = 'spent' and new.order_id is not null then
    perform public.fidelite_historique_recompenses(new.order_id);
  end if;
  return null;
exception when others then
  raise warning 'fidelite_ligne_apres : %', sqlerrm;
  return null;
end $$;

create or replace function public.fidelite_historique_avant()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.order_id is null and exists (
       select 1 from public.loyalty_redemption x
       where x.order_id is not null and x.user_id = new.user_id
         and x.product_id is not distinct from new.product_id
         and x.points_spent = new.points_spent
         and x.created_at > now() - interval '10 minutes') then
    return null;
  end if;
  return new;
exception when others then
  return new;
end $$;

drop trigger if exists aa_fidelite_historique_avant on public.loyalty_redemption;
create trigger aa_fidelite_historique_avant before insert on public.loyalty_redemption
  for each row execute function public.fidelite_historique_avant();

drop trigger if exists zz_fidelite_historique on public.loyalty_points;
create trigger zz_fidelite_historique after insert on public.loyalty_points
  for each row execute function public.fidelite_ligne_apres();

-- Débit relié à une commande (borne, caisse) : une seule fois par commande, solde lu sur tout le groupe
create or replace function public.spend_loyalty_points_interne(p_user_id uuid, p_points integer, p_restaurant_id uuid, p_description text, p_order_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_account uuid := public.franchise_account_id(p_restaurant_id);
  v_group uuid[] := public.franchise_group_ids(p_restaurant_id);
  v_balance int;
begin
  if p_points is null or p_points <= 0 then
    return jsonb_build_object('success', false, 'error', 'Le montant de points doit être supérieur à 0');
  end if;
  perform 1 from public.profiles where id = p_user_id and restaurant_id = v_account for update;
  if not found then
    return jsonb_build_object('success', false, 'error', 'Profil client introuvable');
  end if;
  select greatest(0, coalesce(sum(case when type = 'earned' then points else -points end), 0)) into v_balance
  from public.loyalty_points where user_id = p_user_id and restaurant_id = any(v_group);
  if p_order_id is not null and exists (select 1 from public.loyalty_points where order_id = p_order_id and type = 'spent') then
    return jsonb_build_object('success', true, 'new_balance', v_balance, 'already', true);
  end if;
  if v_balance < p_points then
    return jsonb_build_object('success', false, 'error', 'Solde de points insuffisant', 'current_balance', v_balance);
  end if;
  insert into public.loyalty_points (user_id, restaurant_id, points, type, kind, order_id, description, created_at)
  values (p_user_id, v_account, p_points, 'spent', 'recompense', p_order_id, coalesce(p_description, 'Récompenses'), now());
  return jsonb_build_object('success', true, 'new_balance', v_balance - p_points);
end $$;

create or replace function public.spend_loyalty_points(p_user_id uuid, p_points integer, p_restaurant_id uuid, p_description text, p_order_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.secu_resto_ok($3) then raise exception 'NON_AUTORISE' using errcode = '42501'; end if;
  return public.spend_loyalty_points_interne($1, $2, $3, $4, $5);
end $$;

revoke all on function public.spend_loyalty_points_interne(uuid, integer, uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.spend_loyalty_points(uuid, integer, uuid, text, bigint) to anon, authenticated;
revoke all on function public.fidelite_rendre_recompenses(bigint, text) from public, anon, authenticated;
revoke all on function public.fidelite_historique_recompenses(bigint) from public, anon, authenticated;

-- ─── 7. Historique des récompenses lisible par le gérant ────────────────────
drop policy if exists loy_red_select_gerant on public.loyalty_redemption;
create policy loy_red_select_gerant on public.loyalty_redemption for select to authenticated
  using (public.is_admin_of(restaurant_id));

-- ─── 8. Tableau de suivi ────────────────────────────────────────────────────
-- Tout ce qui sert au restaurateur : clients, points, récompenses, argent, canaux, relances.
-- Chaque chiffre clé a sa valeur sur la période précédente de même durée (évolution en %).
create or replace function public.fidelite_tableau(p_restaurant_id uuid, p_franchise boolean, p_from timestamptz, p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_account uuid := public.franchise_account_id(p_restaurant_id);
  v_group uuid[] := public.franchise_group_ids(p_restaurant_id);
  v_ids uuid[];
  v_daily boolean := (p_to - p_from) <= interval '62 days';
  v_prev timestamptz := p_from - (p_to - p_from);
  v_min_tier int;
  v_out jsonb;
begin
  if p_franchise then
    if not public.is_admin_of(v_account) then raise exception 'NON_AUTORISE' using errcode = '42501'; end if;
    v_ids := v_group;
  else
    if not public.is_admin_of(p_restaurant_id) then raise exception 'NON_AUTORISE' using errcode = '42501'; end if;
    v_ids := array[p_restaurant_id];
  end if;

  select min(t.threshold_points) into v_min_tier
  from public.loyalty_reward_tier t where t.restaurant_id in (v_account, p_restaurant_id) and coalesce(t.active, true);

  with
  lp as (select * from public.loyalty_points where coalesce(store_id, restaurant_id) = any(v_ids) and created_at >= v_prev and created_at < p_to),
  lpp as (select * from lp where created_at >= p_from),
  lpa as (select * from lp where created_at < p_from),
  -- Commandes payées non annulées des deux périodes
  ordall as (
    select o.id, o.restaurant_id, o.created_at, o.total_price, o.points_earned, o.is_paid, o.status, o.comment, o.order_number, o.order_details,
           coalesce(o.order_origin, 'autre') canal, coalesce(o.user_id, o.profile_id) client
    from public.orders o
    where o.restaurant_id = any(v_ids) and o.created_at >= v_prev and o.created_at < p_to
  ),
  ord as (select * from ordall where created_at >= p_from),
  paid as (select * from ord where is_paid and coalesce(status, '') <> 'Annulée'),
  paida as (select * from ordall where created_at < p_from and is_paid and coalesce(status, '') <> 'Annulée'),
  par_client as (select client, count(*) n, sum(total_price) ca from paid where client is not null group by client),
  rw as (
    select o.id order_id, o.restaurant_id, o.created_at, o.client user_id,
           coalesce(nullif(e->>'rewardPoints', '')::int, nullif(e->>'reward_points', '')::int, 0) pts,
           coalesce(nullif(e->>'quantity', '')::int, 1) qty,
           coalesce(e->>'name', e->'product'->>'name', 'Produit') name,
           substring(coalesce(e->>'product_id', e->'product'->>'id', e->>'id', '') from '^[0-9]+')::int pid
    from ord o, jsonb_array_elements(case when jsonb_typeof(o.order_details) = 'array' then o.order_details else '[]'::jsonb end) e
    where coalesce(o.status, '') <> 'Annulée'
      and coalesce((e->>'isReward')::boolean, (e->>'is_reward')::boolean, false)
  ),
  rwv as (select rw.*, coalesce(p.price, 0) * rw.qty valeur from rw left join public.product p on p.id = rw.pid),
  membres as (select distinct id from public.profiles where restaurant_id = any(v_ids) and coalesce(role, 'client') = 'client'),
  bal as (
    select lp2.user_id, greatest(0, sum(case when lp2.type = 'earned' then lp2.points else -lp2.points end)) solde
    from public.loyalty_points lp2 where lp2.restaurant_id = any(v_group) and lp2.user_id in (select id from membres)
    group by lp2.user_id
  ),
  derniere as (
    select coalesce(o.user_id, o.profile_id) user_id, max(o.created_at) le
    from public.orders o
    where o.restaurant_id = any(v_group) and o.is_paid and coalesce(o.user_id, o.profile_id) in (select user_id from bal where solde > 0)
    group by 1
  ),
  tiers as (
    select t.id, t.threshold_points, t.label, t.active,
           (select count(*) from public.loyalty_reward_product rp where rp.tier_id = t.id) produits,
           (select avg(coalesce(v.price, p.price)) from public.loyalty_reward_product rp
              left join public.product p on p.id = rp.product_id
              left join public.product_variants v on v.id = rp.variant_id
            where rp.tier_id = t.id) prix_moyen
    from public.loyalty_reward_tier t where t.restaurant_id = v_account
  ),
  serie as (
    select date_trunc(case when v_daily then 'day' else 'week' end, created_at at time zone 'Europe/Paris') d,
           sum(points) filter (where kind = 'gain') gains,
           sum(points) filter (where type = 'spent') depenses,
           count(distinct user_id) filter (where kind = 'gain') actifs
    from lpp group by 1
  ),
  k as (
    select
      (select count(*) from membres) inscrits,
      (select count(distinct id) from public.profiles where restaurant_id = any(v_ids) and coalesce(role, 'client') = 'client' and created_at >= p_from and created_at < p_to) nouveaux,
      (select count(distinct id) from public.profiles where restaurant_id = any(v_ids) and coalesce(role, 'client') = 'client' and created_at >= v_prev and created_at < p_from) nouveaux_prec,
      (select count(*) from paid) commandes,
      (select count(*) from paid where client is not null) commandes_fideles,
      (select coalesce(sum(total_price), 0) from paid) ca,
      (select coalesce(sum(total_price), 0) from paid where client is not null) ca_fideles,
      (select count(*) from paida) commandes_prec,
      (select count(*) from paida where client is not null) commandes_fideles_prec,
      (select coalesce(sum(total_price), 0) from paida where client is not null) ca_fideles_prec,
      (select count(*) from par_client) clients_venus,
      (select count(distinct client) from paida where client is not null) clients_venus_prec,
      (select count(*) from par_client where n >= 2) clients_revenus,
      (select coalesce(sum(points), 0) from lpp where kind = 'gain') gains,
      (select coalesce(sum(points), 0) from lpa where kind = 'gain') gains_prec,
      (select coalesce(sum(points), 0) from lpp where type = 'spent') depenses,
      (select coalesce(sum(points), 0) from lpa where type = 'spent') depenses_prec,
      (select coalesce(sum(qty), 0) from rw) recompenses,
      (select coalesce(sum(valeur), 0) from rwv) cout
  )
  select jsonb_build_object(
    'periode', jsonb_build_object('du', p_from, 'au', p_to, 'pas', case when v_daily then 'jour' else 'semaine' end),
    'inscrits', k.inscrits, 'nouveaux', k.nouveaux, 'nouveaux_prec', k.nouveaux_prec,
    'commandes', k.commandes, 'commandes_prec', k.commandes_prec,
    'commandes_fideles', k.commandes_fideles, 'commandes_fideles_prec', k.commandes_fideles_prec,
    'ca', k.ca, 'ca_fideles', k.ca_fideles, 'ca_fideles_prec', k.ca_fideles_prec,
    'panier_fideles', case when k.commandes_fideles > 0 then round((k.ca_fideles / k.commandes_fideles)::numeric, 2) else 0 end,
    'panier_autres', case when k.commandes > k.commandes_fideles then round(((k.ca - k.ca_fideles) / (k.commandes - k.commandes_fideles))::numeric, 2) else 0 end,
    'clients_venus', k.clients_venus, 'clients_venus_prec', k.clients_venus_prec, 'clients_revenus', k.clients_revenus,
    'frequence', case when k.clients_venus > 0 then round(k.commandes_fideles::numeric / k.clients_venus, 1) else 0 end,
    'actifs', (select count(distinct user_id) from lpp where kind = 'gain'),
    'gains', k.gains, 'gains_prec', k.gains_prec,
    'depenses', k.depenses, 'depenses_prec', k.depenses_prec,
    'restitutions', (select coalesce(sum(points), 0) from lpp where kind = 'restitution'),
    'ajustements', (select coalesce(sum(case when type = 'earned' then points else -points end), 0) from lpp where kind = 'ajustement'),
    'en_attente', (select coalesce(sum(points_earned), 0) from ord where not coalesce(is_paid, false) and coalesce(status, '') <> 'Annulée' and client is not null),
    'avec_points', (select count(*) from bal where solde > 0),
    'encours', (select coalesce(sum(solde), 0) from bal),
    'prets', (select count(*) from bal where v_min_tier is not null and solde >= v_min_tier),
    'proches', (select count(*) from bal b where exists (select 1 from tiers t where coalesce(t.active, true) and b.solde < t.threshold_points and b.solde >= t.threshold_points - 10)),
    'dormants', (select count(*) from bal b left join derniere d on d.user_id = b.user_id where b.solde > 0 and coalesce(d.le, '-infinity'::timestamptz) < now() - interval '30 days'),
    'dormants_points', (select coalesce(sum(b.solde), 0) from bal b left join derniere d on d.user_id = b.user_id where b.solde > 0 and coalesce(d.le, '-infinity'::timestamptz) < now() - interval '30 days'),
    'premier_palier', v_min_tier,
    'recompenses', k.recompenses, 'clients_recompenses', (select count(distinct user_id) from rw),
    'cout', k.cout,
    -- Valeur d'un point : coût réel des récompenses prises, sinon prix moyen des produits offerts / palier
    'valeur_point', case when k.depenses > 0 and k.cout > 0 then round((k.cout / k.depenses)::numeric, 4)
                         else (select round(avg(prix_moyen / nullif(threshold_points, 0))::numeric, 4) from tiers where prix_moyen is not null) end,
    'par_canal', (select coalesce(jsonb_agg(x order by (x->>'commandes')::int desc), '[]') from (
        select jsonb_build_object('canal', canal, 'commandes', count(*), 'fideles', count(*) filter (where client is not null),
               'ca', coalesce(sum(total_price), 0), 'ca_fideles', coalesce(sum(total_price) filter (where client is not null), 0)) x
        from paid group by canal) z),
    'par_jour', (select coalesce(jsonb_agg(x order by (x->>'j')::int), '[]') from (
        select jsonb_build_object('j', extract(isodow from created_at at time zone 'Europe/Paris')::int,
               'commandes', count(*), 'fideles', count(*) filter (where client is not null)) x
        from paid group by extract(isodow from created_at at time zone 'Europe/Paris')) z),
    'par_palier', (select coalesce(jsonb_agg(x order by (x->>'points')::int), '[]') from (
        select jsonb_build_object('points', rwv.pts,
               'label', (select t.label from tiers t where t.threshold_points = rwv.pts limit 1),
               'nombre', sum(qty), 'cout', sum(valeur)) x
        from rwv group by rwv.pts) z),
    'par_produit', (select coalesce(jsonb_agg(x order by (x->>'nombre')::int desc), '[]') from (
        select jsonb_build_object('nom', name, 'points', pts, 'nombre', sum(qty), 'cout', sum(valeur)) x
        from rwv group by name, pts) z),
    'paliers', (select coalesce(jsonb_agg(jsonb_build_object('points', t.threshold_points, 'label', t.label, 'actif', t.active, 'produits', t.produits,
                  'clients', (select count(*) from bal where solde >= t.threshold_points)) order by t.threshold_points), '[]') from tiers t),
    'serie', (select coalesce(jsonb_agg(jsonb_build_object('d', to_char(d, 'YYYY-MM-DD'), 'gains', coalesce(gains, 0), 'depenses', coalesce(depenses, 0), 'actifs', actifs) order by d), '[]') from serie),
    'magasins', (select coalesce(jsonb_agg(x), '[]') from (
        select jsonb_build_object('id', r.id, 'nom', coalesce(nullif(r.restaurant_name, ''), r.name), 'adresse', r.address,
          'gains', (select coalesce(sum(points), 0) from lpp where store_id = r.id and kind = 'gain'),
          'depenses', (select coalesce(sum(points), 0) from lpp where store_id = r.id and type = 'spent'),
          'actifs', (select count(distinct user_id) from lpp where store_id = r.id and kind = 'gain'),
          'recompenses', (select coalesce(sum(qty), 0) from rw where rw.restaurant_id = r.id),
          'cout', (select coalesce(sum(valeur), 0) from rwv where rwv.restaurant_id = r.id),
          'commandes', (select count(*) from paid where paid.restaurant_id = r.id),
          'commandes_fideles', (select count(*) from paid where paid.restaurant_id = r.id and client is not null),
          'ca_fideles', (select coalesce(sum(total_price), 0) from paid where paid.restaurant_id = r.id and client is not null)) x
        from public.restaurants r where r.id = any(v_ids)) z),
    'meilleurs', (select coalesce(jsonb_agg(x order by (x->>'ca')::numeric desc), '[]') from (
        select jsonb_build_object(
               'nom', coalesce((select nullif(p.customer_name, '') from public.profiles p where p.id = c.client and p.restaurant_id = v_account limit 1),
                               (select nullif(p.customer_name, '') from public.profiles p where p.id = c.client limit 1), 'Client'),
               'commandes', c.n, 'ca', round(c.ca::numeric, 2),
               'solde', coalesce((select solde from bal where bal.user_id = c.client), 0)) x
        from (select * from par_client order by ca desc limit 10) c) z),
    'a_verifier', (select coalesce(jsonb_agg(jsonb_build_object('numero', order_number, 'le', created_at, 'note', left(comment, 140)) order by created_at desc), '[]') from (
        select order_number, created_at, comment from ord where comment ilike '%FIDÉLITÉ NON%' or comment ilike '%FIDELITE NON%' order by created_at desc limit 20) z)
  ) into v_out
  from k;
  return v_out;
end $$;

revoke all on function public.fidelite_tableau(uuid, boolean, timestamptz, timestamptz) from public, anon;
grant execute on function public.fidelite_tableau(uuid, boolean, timestamptz, timestamptz) to authenticated;

commit;
