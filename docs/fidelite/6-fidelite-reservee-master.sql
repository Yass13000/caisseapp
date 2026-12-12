-- Fidélité d'une franchise : seuls le gérant principal (master franchise) et le super admin la modifient.
-- Restaurant seul : son propre gérant, comme avant. Un gérant ne touche plus jamais un autre restaurant.
-- Corrige aussi la recopie franchise pour les récompenses sans restaurant inscrit.
begin;
set local lock_timeout = '3s';

create or replace function public.fidelite_peut_modifier(p_restaurant_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is null then false
    when exists (select 1 from profiles p where p.id = auth.uid() and p.role = 'super_admin') then true
    when p_restaurant_id is null then false
    when cardinality(franchise_group_ids(p_restaurant_id)) > 1 then is_franchise_master_of(p_restaurant_id)
    else is_admin_of(p_restaurant_id)
  end;
$$;
revoke all on function public.fidelite_peut_modifier(uuid) from public, anon;
grant execute on function public.fidelite_peut_modifier(uuid) to authenticated;

drop policy if exists loy_tier_insert_admin on public.loyalty_reward_tier;
drop policy if exists loy_tier_update_admin on public.loyalty_reward_tier;
drop policy if exists loy_tier_delete_admin on public.loyalty_reward_tier;
create policy loy_tier_insert_admin on public.loyalty_reward_tier for insert to authenticated
  with check (public.fidelite_peut_modifier(restaurant_id));
create policy loy_tier_update_admin on public.loyalty_reward_tier for update to authenticated
  using (public.fidelite_peut_modifier(restaurant_id)) with check (public.fidelite_peut_modifier(restaurant_id));
create policy loy_tier_delete_admin on public.loyalty_reward_tier for delete to authenticated
  using (public.fidelite_peut_modifier(restaurant_id));

drop policy if exists loy_tprod_insert_admin on public.loyalty_reward_product;
drop policy if exists loy_tprod_update_admin on public.loyalty_reward_product;
drop policy if exists loy_tprod_delete_admin on public.loyalty_reward_product;
create policy loy_tprod_insert_admin on public.loyalty_reward_product for insert to authenticated
  with check (public.fidelite_peut_modifier(coalesce(restaurant_id, (select t.restaurant_id from public.loyalty_reward_tier t where t.id = tier_id))));
create policy loy_tprod_update_admin on public.loyalty_reward_product for update to authenticated
  using (public.fidelite_peut_modifier(coalesce(restaurant_id, (select t.restaurant_id from public.loyalty_reward_tier t where t.id = tier_id))))
  with check (public.fidelite_peut_modifier(coalesce(restaurant_id, (select t.restaurant_id from public.loyalty_reward_tier t where t.id = tier_id))));
create policy loy_tprod_delete_admin on public.loyalty_reward_product for delete to authenticated
  using (public.fidelite_peut_modifier(coalesce(restaurant_id, (select t.restaurant_id from public.loyalty_reward_tier t where t.id = tier_id))));

-- Récompenses
create or replace function public.fidelite_sync_recompense()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r uuid; src uuid; seuil_new int; seuil_old int;
  t_new bigint; t_old bigint; p_new bigint; p_old bigint; v_new uuid; ligne bigint;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  begin
    src := coalesce(new.restaurant_id, old.restaurant_id,
      (select restaurant_id from loyalty_reward_tier where id = coalesce(new.tier_id, old.tier_id)));
    if src is null then return null; end if;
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

commit;
