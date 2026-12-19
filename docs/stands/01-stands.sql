-- Stands partagés : une borne, deux restaurants (voir AUDIT.md)
--
-- Règle : rien ne change pour les restaurants qui ne sont pas dans un stand ACTIF.
--   - aucune fonction, aucun déclencheur, aucune table existante n'est réécrit ;
--   - les tables orders et restaurants ne reçoivent aucune nouvelle colonne ;
--   - les règles d'accès des commandes deviennent « règle actuelle OU stand », et la partie
--     « stand » est toujours fausse hors stand actif.
-- Annulation : 01-stands-ANNULER.sql

begin;

-- 1. Les stands ------------------------------------------------------------

create table if not exists public.stands (
  id uuid primary key default gen_random_uuid(),
  nom text not null,
  restaurant_hote uuid not null references public.restaurants(id),
  actif boolean not null default false,
  cree_le timestamptz not null default now()
);

create table if not exists public.stand_restaurants (
  stand_id uuid not null references public.stands(id) on delete cascade,
  restaurant_id uuid not null unique references public.restaurants(id),
  primary key (stand_id, restaurant_id)
);

-- Une suite de numéros par stand (restaurant_order_counters n'est pas touchée)
create table if not exists public.stand_order_counters (
  stand_id uuid primary key references public.stands(id) on delete cascade,
  last_reset_time timestamptz,
  current_number int not null default 0
);

-- Trace des commandes passées d'un restaurant à l'autre à l'encaissement
create table if not exists public.stand_encaissements (
  order_id bigint primary key,
  stand_id uuid not null,
  de_restaurant uuid not null,
  vers_restaurant uuid not null,
  encaisse_le timestamptz not null default now()
);

-- Lecture uniquement par les fonctions ci-dessous
alter table public.stands enable row level security;
alter table public.stand_restaurants enable row level security;
alter table public.stand_order_counters enable row level security;
alter table public.stand_encaissements enable row level security;

-- Copie des règles d'accès d'origine, pour l'annulation
create table if not exists public.stand_sauvegarde_regles (
  schema_name text not null,
  table_name text not null,
  policy_name text not null,
  qual text,
  with_check text,
  primary key (schema_name, table_name, policy_name)
);
alter table public.stand_sauvegarde_regles enable row level security;

insert into public.stand_sauvegarde_regles
select schemaname, tablename, policyname, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename = 'orders' and policyname in ('secu_store', 'secu_store_upd'))
   or (schemaname = 'realtime' and tablename = 'messages' and policyname = 'diffusion_commandes_lecture')
on conflict do nothing;

-- 2. Le stand d'un restaurant (pour les applis) ----------------------------
-- null si le restaurant n'est pas dans un stand actif : l'appli garde alors son chemin actuel.

create or replace function public.stand_du_restaurant(p_restaurant uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'stand_id', s.id,
    'nom', s.nom,
    'hote', s.restaurant_hote,
    'restaurants', (
      select jsonb_agg(jsonb_build_object('id', r.id, 'nom', r.name) order by (r.id = s.restaurant_hote) desc, r.name)
      from public.stand_restaurants sr join public.restaurants r on r.id = sr.restaurant_id
      where sr.stand_id = s.id
    )
  )
  from public.stand_restaurants me
  join public.stands s on s.id = me.stand_id and s.actif
  where me.restaurant_id = p_restaurant
$$;

-- 3. Droits : les restaurants du stand de l'appareil ---------------------
-- Vide pour tout appareil hors stand actif.

create or replace function public.stand_ids_visibles()
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  mes text[];
  res text[];
begin
  if not exists (select 1 from public.stands where actif) then
    return '{}';
  end if;
  mes := public.secu_ids_autorises(false);
  if mes is null or cardinality(mes) = 0 then
    return '{}';
  end if;
  select coalesce(array_agg(distinct autre.restaurant_id::text), '{}')
    into res
  from public.stand_restaurants moi
  join public.stands s on s.id = moi.stand_id and s.actif
  join public.stand_restaurants autre on autre.stand_id = s.id
  where moi.restaurant_id::text = any (mes);
  return res;
end;
$$;

-- Règles d'accès : « règle actuelle OU commande récente du stand ».
-- La partie ajoutée vaut faux hors stand actif, le résultat est donc identique pour tous les autres.
do $$
declare
  v_ajout text := '((restaurant_id)::text = ANY ((SELECT stand_ids_visibles() AS stand_ids_visibles)::text[]) AND created_at > (now() - ''36:00:00''::interval))';
  r record;
begin
  for r in select * from public.stand_sauvegarde_regles where schema_name = 'public' and table_name = 'orders' loop
    if r.policy_name = 'secu_store' then
      execute format('alter policy secu_store on public.orders using ((%s) OR %s)', r.qual, v_ajout);
    elsif r.policy_name = 'secu_store_upd' then
      execute format('alter policy secu_store_upd on public.orders using ((%s) OR %s) with check ((%s) OR %s)',
        r.qual, v_ajout, r.with_check, v_ajout);
    end if;
  end loop;

  for r in select * from public.stand_sauvegarde_regles where schema_name = 'realtime' loop
    execute format('alter policy diffusion_commandes_lecture on realtime.messages using ((%s) OR ((realtime.topic() ~~ ''commandes:%%''::text) AND (split_part(realtime.topic(), '':''::text, 2) = ANY ((SELECT public.stand_ids_visibles() AS stand_ids_visibles)::text[]))))',
      r.qual);
  end loop;
end $$;

-- 4. Numéros : une seule suite pour tout le stand ------------------------
-- Passe juste après trg_orders_before_insert (ordre alphabétique) et ne fait rien hors stand actif.
-- Ne remplace que les numéros que la règle actuelle vient de donner (lettre + chiffres).

create or replace function public.stand_numero_commande()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stand uuid;
  v_ids uuid[];
  v_day timestamptz;
  v_sess uuid;
  v_sess_open timestamptz;
  v_reset timestamptz;
  v_cur timestamptz;
  v_num int;
  v_prefix text;
begin
  if new.restaurant_id is null then
    return new;
  end if;

  select s.id into v_stand
  from public.stand_restaurants sr
  join public.stands s on s.id = sr.stand_id and s.actif
  where sr.restaurant_id = new.restaurant_id;

  if v_stand is null then
    return new;
  end if;

  if new.order_number is null or new.order_number !~ '^[A-Za-z][0-9]{2,}$' then
    return new;
  end if;

  v_prefix := left(new.order_number, 1);
  select array_agg(restaurant_id) into v_ids from public.stand_restaurants where stand_id = v_stand;

  if extract(hour from now() at time zone 'Europe/Paris') < 5 then
    v_day := ((now() at time zone 'Europe/Paris')::date - interval '1 day' + time '05:00:00') at time zone 'Europe/Paris';
  else
    v_day := ((now() at time zone 'Europe/Paris')::date + time '05:00:00') at time zone 'Europe/Paris';
  end if;

  -- La suite repart à la PREMIÈRE caisse ouverte du stand (la plus ancienne encore ouverte),
  -- sinon chaque jour à 5 h. La deuxième caisse qui ouvre ne la remet pas à zéro.
  select id, opened_at into v_sess, v_sess_open
  from public.cash_sessions
  where restaurant_id = any (v_ids)
    and (upper(status) = 'OPEN' or closed_at is null)
  order by opened_at asc
  limit 1;

  v_reset := coalesce(v_sess_open, v_day);

  insert into public.stand_order_counters (stand_id, last_reset_time, current_number)
  values (v_stand, v_reset, 0)
  on conflict (stand_id) do nothing;

  select last_reset_time into v_cur
  from public.stand_order_counters
  where stand_id = v_stand
  for update;

  if v_cur is null or v_cur < v_reset then
    v_num := 1;
    if v_sess_open is not null then
      -- Commandes prises avant l'ouverture (caisse fermée) : on continue après elles
      select coalesce(max(substring(o.order_number from '^[A-Za-z]([0-9]+)$')::int), 0) + 1
        into v_num
      from public.orders o
      where o.restaurant_id = any (v_ids)
        and o.created_at >= v_day
        and (o.session_id is null
             or o.session_id in (select id from public.cash_sessions
                                 where restaurant_id = any (v_ids)
                                   and (upper(status) = 'OPEN' or closed_at is null)));
    end if;
    update public.stand_order_counters
       set current_number = v_num, last_reset_time = v_reset
     where stand_id = v_stand;
  else
    update public.stand_order_counters
       set current_number = current_number + 1
     where stand_id = v_stand
    returning current_number into v_num;
  end if;

  new.order_number := v_prefix || case when v_num < 10 then '0' else '' end || v_num::text;
  return new;
end;
$$;

drop trigger if exists trg_orders_stand_numero on public.orders;
create trigger trg_orders_stand_numero
  before insert on public.orders
  for each row execute function public.stand_numero_commande();

-- 5. Encaissement d'une commande du stand --------------------------------
-- La commande passe dans le restaurant de la caisse qui encaisse, en une seule opération.

create or replace function public.stand_encaisser(p_order_id bigint, p_restaurant uuid, p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  mes text[];
  o public.orders;
  v_stand_o uuid;
  v_stand_t uuid;
  v_sess uuid;
  v_user uuid;
  k text;
  v_sets text := '';
begin
  mes := public.secu_ids_autorises(false);
  if not (p_restaurant::text = any (mes) or '*' = any (mes)) then
    raise exception 'STAND_INTERDIT';
  end if;

  if coalesce((p_patch ->> 'is_paid')::boolean, false) is not true then
    raise exception 'STAND_PAIEMENT_MANQUANT';
  end if;

  select * into o from public.orders where id = p_order_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'raison', 'introuvable');
  end if;
  if coalesce(o.is_paid, false) then
    return jsonb_build_object('ok', false, 'raison', 'deja_encaissee', 'restaurant_id', o.restaurant_id);
  end if;
  if o.status = 'Annulée' then
    return jsonb_build_object('ok', false, 'raison', 'annulee');
  end if;

  select sr.stand_id into v_stand_o from public.stand_restaurants sr
    join public.stands s on s.id = sr.stand_id and s.actif where sr.restaurant_id = o.restaurant_id;
  select sr.stand_id into v_stand_t from public.stand_restaurants sr
    join public.stands s on s.id = sr.stand_id and s.actif where sr.restaurant_id = p_restaurant;
  if v_stand_o is null or v_stand_t is null or v_stand_o <> v_stand_t then
    raise exception 'STAND_DIFFERENT';
  end if;

  -- Session ouverte du restaurant qui encaisse
  v_sess := nullif(p_patch ->> 'session_id', '')::uuid;
  if v_sess is null or not exists (
       select 1 from public.cash_sessions
       where id = v_sess and restaurant_id = p_restaurant
         and (upper(status) = 'OPEN' or closed_at is null)) then
    select id into v_sess from public.cash_sessions
    where restaurant_id = p_restaurant and (upper(status) = 'OPEN' or closed_at is null)
    order by opened_at desc limit 1;
  end if;
  if v_sess is null then
    return jsonb_build_object('ok', false, 'raison', 'caisse_fermee');
  end if;

  -- Fiche client dans le restaurant qui encaisse (clé client + restaurant)
  v_user := coalesce(nullif(p_patch ->> 'user_id', '')::uuid, o.user_id);
  if v_user is not null and p_restaurant <> o.restaurant_id
     and not exists (select 1 from public.profiles where id = v_user and restaurant_id = p_restaurant) then
    insert into public.profiles
    select (jsonb_populate_record(null::public.profiles, to_jsonb(p) || jsonb_build_object(
      'restaurant_id', p_restaurant, 'role', 'client', 'loyalty_points', 0, 'loyalty_code', null,
      'is_franchise_master', false, 'is_driver', false, 'is_driver_online', false, 'cash_float', null,
      'created_at', now(), 'updated_at', now()))).*
    from public.profiles p
    where p.id = v_user and p.restaurant_id = o.restaurant_id;
  end if;

  -- Champs envoyés par la caisse (paiement, contenu, client), sauf ceux que la fonction gère
  for k in select jsonb_object_keys(p_patch) loop
    if k in ('id', 'restaurant_id', 'order_number', 'created_at', 'session_id', 'order_origin', 'machine_id') then
      continue;
    end if;
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'orders' and column_name = k) then
      v_sets := v_sets || format('%I = r.%I, ', k, k);
    end if;
  end loop;

  execute format(
    'update public.orders o set %s restaurant_id = $1, session_id = $2
       from jsonb_populate_record(null::public.orders, $3) r
      where o.id = $4', v_sets)
  using p_restaurant, v_sess, p_patch, p_order_id;

  if p_restaurant <> o.restaurant_id then
    insert into public.stand_encaissements (order_id, stand_id, de_restaurant, vers_restaurant)
    values (p_order_id, v_stand_o, o.restaurant_id, p_restaurant)
    on conflict (order_id) do nothing;
  end if;

  return jsonb_build_object('ok', true, 'order_number', o.order_number,
                            'restaurant_id', p_restaurant, 'session_id', v_sess);
end;
$$;

revoke all on function public.stand_encaisser(bigint, uuid, jsonb) from public;
grant execute on function public.stand_encaisser(bigint, uuid, jsonb) to anon, authenticated;
grant execute on function public.stand_du_restaurant(uuid) to anon, authenticated;
grant execute on function public.stand_ids_visibles() to anon, authenticated;

commit;
