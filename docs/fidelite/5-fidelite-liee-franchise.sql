-- Fidélité liée dans une franchise : un palier ou une récompense ajouté, modifié ou retiré
-- dans un magasin l'est aussi dans tous les magasins de la même franchise.
-- Correspondance : palier = même seuil ; produit = même nom (+ même catégorie si possible) ;
-- taille = même nom de variante. Un produit absent d'un magasin y est ignoré.
-- Une erreur de recopie n'empêche jamais l'enregistrement d'origine.
begin;
set local lock_timeout = '3s';

-- Produit équivalent dans un autre magasin
create or replace function public.fidelite_produit_equivalent(p_product bigint, p_resto uuid)
returns bigint language sql stable security definer set search_path = public as $$
  select coalesce(
    (select t.id from product s join product t on t.restaurant_id = p_resto and lower(trim(t.name)) = lower(trim(s.name))
       and lower(coalesce(t.category,'')) = lower(coalesce(s.category,'')) where s.id = p_product limit 1),
    (select t.id from product s join product t on t.restaurant_id = p_resto and lower(trim(t.name)) = lower(trim(s.name))
       where s.id = p_product
       and (select count(*) from product u where u.restaurant_id = p_resto and lower(trim(u.name)) = lower(trim(s.name))) = 1
       limit 1));
$$;

-- Taille équivalente sur le produit cible (null si pas de taille ; -1 si introuvable)
create or replace function public.fidelite_variante_equivalente(p_variant uuid, p_product bigint)
returns uuid language sql stable security definer set search_path = public as $$
  select case when p_variant is null then null else
    (select t.id from product_variants s join product_variants t on t.product_id = p_product
       and lower(trim(t.variant_name)) = lower(trim(s.variant_name)) where s.id = p_variant limit 1) end;
$$;

-- Paliers
create or replace function public.fidelite_sync_palier()
returns trigger language plpgsql security definer set search_path = public as $$
declare r uuid; src uuid;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  src := coalesce(new.restaurant_id, old.restaurant_id);
  begin
    foreach r in array franchise_group_ids(src) loop
      continue when r = src;
      if tg_op = 'INSERT' then
        insert into loyalty_reward_tier (threshold_points, label, active, restaurant_id)
        select new.threshold_points, new.label, new.active, r
        where not exists (select 1 from loyalty_reward_tier x where x.restaurant_id = r and x.threshold_points = new.threshold_points);
      elsif tg_op = 'UPDATE' then
        if exists (select 1 from loyalty_reward_tier x where x.restaurant_id = r and x.threshold_points = old.threshold_points) then
          update loyalty_reward_tier set threshold_points = new.threshold_points, label = new.label, active = new.active, updated_at = now()
          where restaurant_id = r and threshold_points = old.threshold_points
            and (new.threshold_points = old.threshold_points
                 or not exists (select 1 from loyalty_reward_tier y where y.restaurant_id = r and y.threshold_points = new.threshold_points));
        else
          insert into loyalty_reward_tier (threshold_points, label, active, restaurant_id)
          select new.threshold_points, new.label, new.active, r
          where not exists (select 1 from loyalty_reward_tier x where x.restaurant_id = r and x.threshold_points = new.threshold_points);
        end if;
      else
        delete from loyalty_reward_tier where restaurant_id = r and threshold_points = old.threshold_points;
      end if;
    end loop;
  exception when others then
    raise warning 'fidelite_sync_palier : %', sqlerrm;
  end;
  return null;
end $$;

-- Récompenses
create or replace function public.fidelite_sync_recompense()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r uuid; src uuid; seuil_new int; seuil_old int;
  t_new bigint; t_old bigint; p_new bigint; p_old bigint; v_new uuid; ligne bigint;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  src := coalesce(new.restaurant_id, old.restaurant_id);
  begin
    if tg_op <> 'DELETE' then select threshold_points into seuil_new from loyalty_reward_tier where id = new.tier_id; end if;
    if tg_op <> 'INSERT' then select threshold_points into seuil_old from loyalty_reward_tier where id = old.tier_id; end if;
    foreach r in array franchise_group_ids(src) loop
      continue when r = src;
      t_new := null; t_old := null; p_new := null; p_old := null; v_new := null; ligne := null;
      if tg_op <> 'DELETE' then
        select id into t_new from loyalty_reward_tier where restaurant_id = r and threshold_points = seuil_new;
        p_new := fidelite_produit_equivalent(new.product_id, r);
        if p_new is not null then v_new := fidelite_variante_equivalente(new.variant_id, p_new); end if;
      end if;
      if tg_op <> 'INSERT' then
        select id into t_old from loyalty_reward_tier where restaurant_id = r and threshold_points = seuil_old;
        p_old := fidelite_produit_equivalent(old.product_id, r);
        if t_old is not null and p_old is not null then
          select id into ligne from loyalty_reward_product
          where tier_id = t_old and product_id = p_old and formule = old.formule limit 1;
        end if;
      end if;

      if tg_op = 'DELETE' then
        if ligne is not null then delete from loyalty_reward_product where id = ligne; end if;
        continue;
      end if;

      -- Ajout ou modification : il faut le palier, le produit et (si besoin) la taille
      if t_new is null or p_new is null or (new.variant_id is not null and v_new is null) then
        if ligne is not null then delete from loyalty_reward_product where id = ligne; end if;
        continue;
      end if;

      if ligne is not null then
        update loyalty_reward_product
           set tier_id = t_new, product_id = p_new, variant_id = v_new, formule = new.formule, sort_order = new.sort_order
         where id = ligne
           and not exists (select 1 from loyalty_reward_product z where z.tier_id = t_new and z.product_id = p_new
                           and z.formule = new.formule and z.id <> ligne);
      else
        insert into loyalty_reward_product (tier_id, product_id, variant_id, restaurant_id, sort_order, formule)
        select t_new, p_new, v_new, r, new.sort_order, new.formule
        where not exists (select 1 from loyalty_reward_product z where z.tier_id = t_new and z.product_id = p_new and z.formule = new.formule);
      end if;
    end loop;
  exception when others then
    raise warning 'fidelite_sync_recompense : %', sqlerrm;
  end;
  return null;
end $$;

revoke all on function public.fidelite_sync_palier() from public, anon, authenticated;
revoke all on function public.fidelite_sync_recompense() from public, anon, authenticated;
revoke all on function public.fidelite_produit_equivalent(bigint, uuid) from public, anon, authenticated;
revoke all on function public.fidelite_variante_equivalente(uuid, bigint) from public, anon, authenticated;

drop trigger if exists zz_fidelite_sync_palier on public.loyalty_reward_tier;
create trigger zz_fidelite_sync_palier
  after insert or update of threshold_points, label, active or delete on public.loyalty_reward_tier
  for each row execute function public.fidelite_sync_palier();

drop trigger if exists zz_fidelite_sync_recompense on public.loyalty_reward_product;
create trigger zz_fidelite_sync_recompense
  after insert or update of tier_id, product_id, variant_id, formule, sort_order or delete on public.loyalty_reward_product
  for each row execute function public.fidelite_sync_recompense();

commit;
