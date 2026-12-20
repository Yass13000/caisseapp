-- Master : créer en un clic le restaurant 2 d'un stand, copie du restaurant hôte.
--  - fiche du restaurant copiée (couleurs, logo, modes, délais, TVA…), sauf le nom, l'adresse web et les infos légales
--  - toute la carte copiée par la franchise (même carte et fidélité commune, synchronisées ensuite)
--  - zones de livraison, horaires et protection des commandes copiés
--  - stand créé, coupé : on l'active avant l'ouverture des caisses
-- Refusé si l'hôte est déjà dans un stand ou dans une franchise de plusieurs restaurants
-- (une franchise existante n'est jamais modifiée).
-- Réservé au super admin. Annulation : 04-creer-restaurant-stand-ANNULER.sql

begin;

create or replace function public.master_creer_restaurant_stand(p_source uuid, p_nom text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  src public.restaurants%rowtype;
  new_id uuid := gen_random_uuid();
  base_slug text;
  new_slug text;
  n int := 1;
  rec jsonb;
  prev_headers text;
begin
  if not public.master_est_super_admin() then raise exception 'MASTER_INTERDIT'; end if;
  if coalesce(trim(p_nom), '') = '' then raise exception 'Nom manquant'; end if;
  select * into src from public.restaurants where id = p_source;
  if src.id is null then raise exception 'Restaurant introuvable'; end if;
  if exists (select 1 from public.stand_restaurants where restaurant_id = p_source) then
    raise exception 'Ce restaurant est déjà dans un stand';
  end if;
  if src.franchise_main_id is not null
     or exists (select 1 from public.restaurants r where r.franchise_main_id = p_source and r.id <> p_source) then
    raise exception 'Ce restaurant est dans une franchise';
  end if;

  base_slug := trim(both '-' from regexp_replace(lower(translate(trim(p_nom),
    'àâäáãåçéèêëíìîïñóòôöõúùûüýÿÀÂÄÁÃÅÇÉÈÊËÍÌÎÏÑÓÒÔÖÕÚÙÛÜÝ', 'aaaaaaceeeeiiiinooooouuuuyyaaaaaaceeeeiiiinooooouuuuy')), '[^a-z0-9]+', '-', 'g'));
  if base_slug = '' then base_slug := 'stand'; end if;
  new_slug := base_slug;
  while exists (select 1 from public.restaurants where slug = new_slug) loop
    n := n + 1; new_slug := base_slug || '-' || n;
  end loop;

  rec := to_jsonb(src)
    - 'custom_domain' - 'pwa_url' - 'franchise_group_id' - 'gogift_lien_avis'
    || jsonb_build_object(
      'id', new_id, 'created_at', now(), 'legal_info', '{}'::jsonb, 'name', trim(p_nom), 'restaurant_name', trim(p_nom), 'app_name', trim(p_nom),
      'slug', new_slug, 'franchise_main_id', p_source, 'is_franchise_group', false, 'gogift_actif', false);
  insert into public.restaurants select * from jsonb_populate_record(null::public.restaurants, rec);

  insert into public.delivery_zones (restaurant_id, max_distance_km, delivery_fee)
    select new_id, max_distance_km, delivery_fee from public.delivery_zones where restaurant_id = p_source;
  insert into public.opening_hours (restaurant_id, day_of_week, day_name, is_closed,
      open_time_lunch, close_time_lunch, open_time_evening, close_time_evening)
    select new_id, day_of_week, day_name, is_closed, open_time_lunch, close_time_lunch, open_time_evening, close_time_evening
      from public.opening_hours where restaurant_id = p_source;
  insert into public.secu_stores (restaurant_id, actif, inscription)
    select new_id, actif, inscription from public.secu_stores where restaurant_id = p_source;

  -- Carte : copiée par la franchise (le groupe ne contient que l'hôte et le nouveau restaurant)
  perform public.franchise_push_missing(p_source);
  -- Images que la franchise garde propres à chaque magasin (présentation…) : copiées aussi pour un stand
  -- (« ce magasin seulement » : rien n'est renvoyé vers l'hôte)
  prev_headers := current_setting('request.headers', true);
  perform set_config('franchise.force_sync', 'off', true);
  perform set_config('request.headers', (coalesce(nullif(prev_headers, '')::jsonb, '{}'::jsonb) || '{"x-franchise-scope":"one"}'::jsonb)::text, true);
  insert into public.restaurant_images (nom, image_url, restaurant_id, button_text, button_bg_color, button_text_color, target_category, is_active)
    select i.nom, i.image_url, new_id, i.button_text, i.button_bg_color, i.button_text_color, i.target_category, i.is_active
      from public.restaurant_images i
     where i.restaurant_id = p_source
       and not exists (select 1 from public.restaurant_images j where j.restaurant_id = new_id and j.nom is not distinct from i.nom);
  perform set_config('request.headers', coalesce(prev_headers, ''), true);

  insert into public.stands (nom, restaurant_hote, restaurant_2, actif)
    values (src.name || ' / ' || trim(p_nom), p_source, new_id, false);

  return new_id;
end $$;

revoke all on function public.master_creer_restaurant_stand(uuid, text) from public, anon;
grant execute on function public.master_creer_restaurant_stand(uuid, text) to authenticated;

commit;
