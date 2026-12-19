-- Master (SuperAd) : transformer un restaurant en franchise ou en stand, réservé au super admin.
-- Purement additif : trois fonctions, aucune table ni règle existante modifiée.
-- Annulation : 03-master-ANNULER.sql

begin;

create or replace function public.master_est_super_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'super_admin');
$$;

-- Lecture : franchise et stand d'un restaurant
create or replace function public.master_regroupement(p_restaurant uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r jsonb; s record;
begin
  if not public.master_est_super_admin() then raise exception 'MASTER_INTERDIT'; end if;
  select jsonb_build_object('franchise_main_id', x.franchise_main_id) into r from public.restaurants x where x.id = p_restaurant;
  select st.* into s from public.stands st
    join public.stand_restaurants sr on sr.stand_id = st.id
   where sr.restaurant_id = p_restaurant limit 1;
  if s.id is not null then
    r := r || jsonb_build_object('stand', jsonb_build_object(
      'id', s.id, 'nom', s.nom, 'hote', s.restaurant_hote, 'restaurant_2', s.restaurant_2, 'actif', s.actif));
  end if;
  return r;
end $$;

-- Franchise : p_main null = restaurant seul. Avec un principal, la carte du principal est reliée puis copiée.
create or replace function public.master_franchise(p_restaurant uuid, p_main uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.master_est_super_admin() then raise exception 'MASTER_INTERDIT'; end if;
  if p_main = p_restaurant then raise exception 'Un restaurant ne peut pas être sa propre franchise'; end if;
  if p_main is not null and exists (select 1 from public.restaurants where id = p_main and franchise_main_id is not null and franchise_main_id <> id) then
    raise exception 'Le restaurant principal est lui-même une franchise';
  end if;
  update public.restaurants set franchise_main_id = p_main where id = p_restaurant;
  if p_main is not null then
    perform public.franchise_relink(p_main);
    perform public.franchise_push_missing(p_main);
  end if;
end $$;

-- Stand : p_partenaire null = plus de stand. p_hote = restaurant de la borne (cartes bancaires de la borne).
create or replace function public.master_stand(p_restaurant uuid, p_partenaire uuid, p_hote uuid, p_actif boolean)
returns void language plpgsql security definer set search_path = public as $$
declare sid uuid; autre uuid; n1 text; n2 text;
begin
  if not public.master_est_super_admin() then raise exception 'MASTER_INTERDIT'; end if;
  select st.id into sid from public.stands st join public.stand_restaurants sr on sr.stand_id = st.id
   where sr.restaurant_id = p_restaurant limit 1;
  if p_partenaire is null then
    if sid is not null then
      delete from public.stand_restaurants where stand_id = sid;
      delete from public.stand_order_counters where stand_id = sid;
      delete from public.stands where id = sid;
    end if;
    return;
  end if;
  if p_partenaire = p_restaurant then raise exception 'Choisissez un autre restaurant'; end if;
  if p_hote is distinct from p_restaurant and p_hote is distinct from p_partenaire then raise exception 'Hôte invalide'; end if;
  if exists (select 1 from public.stand_restaurants sr where sr.restaurant_id = p_partenaire and sr.stand_id is distinct from sid) then
    raise exception 'Ce restaurant est déjà dans un autre stand';
  end if;
  autre := case when p_hote = p_restaurant then p_partenaire else p_restaurant end;
  select name into n1 from public.restaurants where id = p_hote;
  select name into n2 from public.restaurants where id = autre;
  if sid is null then
    insert into public.stands (nom, restaurant_hote, restaurant_2, actif)
    values (coalesce(n1, '?') || ' / ' || coalesce(n2, '?'), p_hote, autre, coalesce(p_actif, false));
  else
    update public.stands set restaurant_hote = p_hote, restaurant_2 = autre, actif = coalesce(p_actif, false),
      nom = coalesce(n1, '?') || ' / ' || coalesce(n2, '?') where id = sid;
  end if;
end $$;

revoke all on function public.master_est_super_admin() from public, anon;
revoke all on function public.master_regroupement(uuid) from public, anon;
revoke all on function public.master_franchise(uuid, uuid) from public, anon;
revoke all on function public.master_stand(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.master_est_super_admin() to authenticated;
grant execute on function public.master_regroupement(uuid) to authenticated;
grant execute on function public.master_franchise(uuid, uuid) to authenticated;
grant execute on function public.master_stand(uuid, uuid, uuid, boolean) to authenticated;

commit;
