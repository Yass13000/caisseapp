-- =============================================================================
-- APPAREILS AUTORISÉS (triangle admin / caisse / borne) — à exécuter UNE FOIS
-- =============================================================================
-- L'admin scanne le QR d'une caisse ou d'une borne : sa clé publique est inscrite ici.
-- Les caisses et bornes inscrites d'un même restaurant se font alors confiance.
--   • écriture : seulement par les fonctions ci-dessous, réservées aux admins du restaurant ;
--   • lecture : seulement restaurant par restaurant (clés PUBLIQUES, rien de secret).
-- Ajoute une table et trois fonctions. Ne modifie aucune donnée existante.
-- Pour tout annuler : appareils-autorises-ANNULER.sql
-- =============================================================================
begin;

create table if not exists public.device_trust (
  restaurant_id uuid not null,
  device_id text not null check (length(device_id) between 6 and 80),
  device_type text not null check (device_type in ('pos', 'kiosk')),
  name text not null default '' check (length(name) <= 60),
  pub text not null check (pub ~ '^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$'),
  created_at timestamptz not null default now(),
  created_by uuid,
  primary key (restaurant_id, device_id)
);
alter table public.device_trust enable row level security;
revoke all on public.device_trust from public, anon, authenticated;

create or replace function public.device_trust_list(p_restaurant_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.device_id, 'type', d.device_type, 'name', d.name, 'pub', d.pub, 'at', d.created_at)
    order by d.created_at), '[]'::jsonb)
  from device_trust d where d.restaurant_id = p_restaurant_id
$$;

create or replace function public.device_trust_add(
  p_restaurant_id uuid, p_device_id text, p_device_type text, p_name text, p_pub text
) returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or p_restaurant_id is null or not coalesce(public.is_admin_of(p_restaurant_id), false) then
    raise exception 'RESERVE_ADMIN';
  end if;
  if (select count(*) from device_trust where restaurant_id = p_restaurant_id) >= 60 then
    raise exception 'TROP_APPAREILS';
  end if;
  insert into device_trust (restaurant_id, device_id, device_type, name, pub, created_by)
  values (p_restaurant_id, p_device_id, p_device_type, left(coalesce(p_name, ''), 60), p_pub, auth.uid())
  on conflict (restaurant_id, device_id) do update
    set device_type = excluded.device_type, name = excluded.name, pub = excluded.pub,
        created_at = now(), created_by = excluded.created_by;
end $$;

create or replace function public.device_trust_remove(p_restaurant_id uuid, p_device_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or p_restaurant_id is null or not coalesce(public.is_admin_of(p_restaurant_id), false) then
    raise exception 'RESERVE_ADMIN';
  end if;
  delete from device_trust where restaurant_id = p_restaurant_id and device_id = p_device_id;
end $$;

revoke all on function public.device_trust_list(uuid) from public;
revoke all on function public.device_trust_add(uuid, text, text, text, text) from public, anon;
revoke all on function public.device_trust_remove(uuid, text) from public, anon;
grant execute on function public.device_trust_list(uuid) to anon, authenticated;
grant execute on function public.device_trust_add(uuid, text, text, text, text) to authenticated;
grant execute on function public.device_trust_remove(uuid, text) to authenticated;

commit;
