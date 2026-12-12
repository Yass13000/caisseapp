-- Essais liaison franchise + droits, tout annulé à la fin (erreur volontaire avec le rapport)
do $$
declare
  mart uuid := '14ca29fb-17fc-4af2-a3d5-5007a3040304';
  cap uuid := '20b688eb-f8b9-47cb-b609-4905c189dde8';
  vis uuid := 'd4b2d25f-8b8e-4982-b7ff-1e337abd05d4';
  grp uuid[] := franchise_group_ids('14ca29fb-17fc-4af2-a3d5-5007a3040304');
  master uuid; gcap uuid; gnd uuid; nd uuid;
  t120 bigint; rid bigint; tid bigint; n int; txt text; rep text := '';
begin
  select p.id into master from profiles p where p.is_franchise_master and p.restaurant_id = mart limit 1;
  select p.id into gcap from profiles p where p.role = 'admin' and p.restaurant_id = cap
    and not exists (select 1 from profiles q where q.id = p.id and q.is_franchise_master) limit 1;
  select r.id into nd from restaurants r where r.restaurant_name = 'NEW DELICE' limit 1;
  select p.id into gnd from profiles p where p.role = 'admin' and p.restaurant_id = nd limit 1;
  select id into t120 from loyalty_reward_tier where restaurant_id = mart and threshold_points = 120;
  rep := format('comptes trouvés master=%s gerant_capelette=%s gerant_autre=%s | ', master is not null, gcap is not null, gnd is not null);

  -- ===== Gérant principal =====
  perform set_config('request.jwt.claims', json_build_object('sub', master, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';

  insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order) values (t120, 750, mart, 7) returning id into rid;
  select count(*) into n from loyalty_reward_product rp join product p on p.id = rp.product_id join loyalty_reward_tier t on t.id = rp.tier_id
    where p.name = 'Tenders' and t.threshold_points = 120 and t.restaurant_id = any(grp);
  rep := rep || format('1 master ajoute Tenders à Martigues → %s magasins %s | ', n, case when n = 4 then 'OK' else 'KO' end);

  update loyalty_reward_product set sort_order = 9 where id = rid;
  select count(*) into n from loyalty_reward_product rp join product p on p.id = rp.product_id join loyalty_reward_tier t on t.id = rp.tier_id
    where p.name = 'Tenders' and t.threshold_points = 120 and t.restaurant_id = any(grp) and rp.sort_order = 9;
  rep := rep || format('2 ordre changé partout : %s %s | ', n, case when n = 4 then 'OK' else 'KO' end);

  delete from loyalty_reward_product where id = rid;
  select count(*) into n from loyalty_reward_product rp join product p on p.id = rp.product_id join loyalty_reward_tier t on t.id = rp.tier_id
    where p.name = 'Tenders' and t.threshold_points = 120 and t.restaurant_id = any(grp);
  rep := rep || format('3 retiré partout : reste %s %s | ', n, case when n = 0 then 'OK' else 'KO' end);

  insert into loyalty_reward_tier (threshold_points, label, active, restaurant_id) values (150, 'Essai', true, cap) returning id into tid;
  select count(*) into n from loyalty_reward_tier where threshold_points = 150 and restaurant_id = any(grp);
  rep := rep || format('4 master crée un palier depuis Capelette → %s magasins %s | ', n, case when n = 4 then 'OK' else 'KO' end);

  update loyalty_reward_tier set label = 'Essai 2', active = false where id = tid;
  select count(*) into n from loyalty_reward_tier where threshold_points = 150 and not active and label = 'Essai 2' and restaurant_id = any(grp);
  rep := rep || format('5 palier renommé et désactivé partout : %s %s | ', n, case when n = 4 then 'OK' else 'KO' end);

  insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order, variant_id, formule)
    values (tid, 751, null, 1, 'e730bb39-ffdc-4c41-9ce2-1b6be4541fab', 'seul');  -- Samboussa x6, sans restaurant inscrit
  select count(*) into n from loyalty_reward_product rp join product p on p.id = rp.product_id join product_variants v on v.id = rp.variant_id
    join loyalty_reward_tier t on t.id = rp.tier_id
    where p.name = 'Samboussa' and trim(v.variant_name) = '6' and t.threshold_points = 150 and t.restaurant_id = any(grp) and p.restaurant_id = t.restaurant_id;
  rep := rep || format('6 ajout sans restaurant inscrit, bonne taille et bon produit partout : %s %s | ', n, case when n = 4 then 'OK' else 'KO' end);

  insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order, formule) values (tid, 1361, cap, 2, 'menu');  -- Steak en menu depuis Capelette
  select count(*) into n from loyalty_reward_product rp join product p on p.id = rp.product_id join loyalty_reward_tier t on t.id = rp.tier_id
    where p.name = 'Steak' and rp.formule = 'menu' and t.threshold_points = 150 and t.restaurant_id = any(grp);
  rep := rep || format('7 Steak en menu recopié : %s %s | ', n, case when n = 4 then 'OK' else 'KO' end);

  delete from loyalty_reward_tier where threshold_points = 150 and restaurant_id = vis;
  select count(*) into n from loyalty_reward_tier where threshold_points = 150 and restaurant_id = any(grp);
  rep := rep || format('8 palier supprimé depuis La Viste → reste %s %s | ', n, case when n = 0 then 'OK' else 'KO' end);

  -- ===== Gérant de Capelette (pas master) =====
  perform set_config('request.jwt.claims', json_build_object('sub', gcap, 'role', 'authenticated')::text, true);
  begin
    insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order)
      select id, 1257, cap, 9 from loyalty_reward_tier where restaurant_id = cap and threshold_points = 120;
    rep := rep || '9 gérant Capelette ajoute : KO (accepté) | ';
  exception when insufficient_privilege then rep := rep || '9 gérant Capelette ajoute : refusé OK | ';
  end;
  update loyalty_reward_tier set label = 'Pirate' where restaurant_id = cap and threshold_points = 40;
  get diagnostics n = row_count;
  rep := rep || format('10 gérant Capelette renomme un palier : %s ligne %s | ', n, case when n = 0 then 'OK' else 'KO' end);
  delete from loyalty_reward_product where restaurant_id = cap;
  get diagnostics n = row_count;
  rep := rep || format('11 gérant Capelette supprime : %s ligne %s | ', n, case when n = 0 then 'OK' else 'KO' end);
  select count(*) into n from loyalty_reward_tier where restaurant_id = cap;
  rep := rep || format('12 gérant Capelette lit toujours les paliers : %s %s | ', n, case when n >= 3 then 'OK' else 'KO' end);

  -- ===== Gérant d'un restaurant seul =====
  if gnd is not null then
    perform set_config('request.jwt.claims', json_build_object('sub', gnd, 'role', 'authenticated')::text, true);
    begin
      insert into loyalty_reward_tier (threshold_points, label, active, restaurant_id) values (200, 'Essai', true, nd);
      rep := rep || '13 gérant New Délice modifie chez lui : OK | ';
    exception when others then rep := rep || '13 gérant New Délice chez lui : KO ' || sqlerrm || ' | ';
    end;
    begin
      insert into loyalty_reward_tier (threshold_points, label, active, restaurant_id) values (200, 'Essai', true, mart);
      rep := rep || '14 gérant New Délice chez Regal : KO (accepté) | ';
    exception when insufficient_privilege then rep := rep || '14 gérant New Délice chez Regal : refusé OK | ';
    end;
  end if;

  -- ===== Personne connectée =====
  execute 'reset role';
  execute 'set local role anon';
  begin
    insert into loyalty_reward_tier (threshold_points, label, active, restaurant_id) values (200, 'Essai', true, mart);
    rep := rep || '15 visiteur : KO (accepté) | ';
  exception when insufficient_privilege then rep := rep || '15 visiteur : refusé OK | ';
  end;
  execute 'reset role';

  raise exception 'RAPPORT (tout est annulé) || %', rep;
end $$;
