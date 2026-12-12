-- Essais complets de la fidélité, sans rien garder : le bloc se termine par une erreur volontaire
-- qui annule tout (le rapport est dans le message d'erreur).
do $$
declare
  u uuid := '4b3ea3dc-5de1-496e-bdf2-9d864bad6231';
  store uuid := '87cd809a-0130-4ae2-84c9-2077f871a46d';  -- Malpassé
  acct uuid := '14ca29fb-17fc-4af2-a3d5-5007a3040304';   -- Martigues (compte)
  oid bigint; gid bigint;
  rep text := '';
  v int; v2 int; j jsonb; bal0 int; bal1 int;
  ok_count int := 0; ko_count int := 0;
  procedure_check text;
begin
  select greatest(0, coalesce(sum(case when type='earned' then points else -points end),0)) into bal0
    from loyalty_points where user_id = u and restaurant_id = any(franchise_group_ids(store));

  -- 1. Commande borne non payée, l'appareil annonce 999 points
  insert into orders (restaurant_id, user_id, profile_id, total_price, points_earned, is_paid, status, order_origin, order_details)
  values (store, u, u, 12.40, 999, false, 'Nouvelle', 'borne',
          '[{"name":"Giant","product_id":1054,"quantity":1,"price":0,"isReward":true,"rewardPoints":40},{"name":"Frites","product_id":1054,"quantity":1,"price":3}]'::jsonb)
  returning id into oid;
  select points_earned into v from orders where id = oid;
  rep := rep || format('1 points calculés par la base (12,40 € → 24) : %s %s | ', v, case when v = 24 then 'OK' else 'KO' end);
  select count(*) into v from loyalty_points where order_id = oid and kind = 'gain';
  rep := rep || format('2 pas de gain avant paiement : %s %s | ', v, case when v = 0 then 'OK' else 'KO' end);

  -- 2. Paiement
  update orders set is_paid = true, status = 'En cours' where id = oid;
  select coalesce(sum(points),0) into v from loyalty_points where order_id = oid and kind = 'gain';
  rep := rep || format('3 gain au paiement (24) : %s %s | ', v, case when v = 24 then 'OK' else 'KO' end);
  update orders set is_paid = true where id = oid;  -- paiement répété
  select count(*) into v from loyalty_points where order_id = oid and kind = 'gain';
  rep := rep || format('4 un seul gain malgré 2 paiements : %s %s | ', v, case when v = 1 then 'OK' else 'KO' end);

  -- 3. Correction en caisse : total 20 €
  update orders set total_price = 20 where id = oid;
  select points_earned into v from orders where id = oid;
  select coalesce(sum(points),0) into v2 from loyalty_points where order_id = oid and kind = 'gain';
  rep := rep || format('5 correction 20 € → 40 pts / gain 40 : %s / %s %s | ', v, v2, case when v = 40 and v2 = 40 then 'OK' else 'KO' end);

  -- 4. Récompense de 40 pts reliée à la commande
  j := spend_loyalty_points_interne(u, 40, acct, 'Essai récompense', oid);
  rep := rep || format('6 débit récompense : %s %s | ', j->>'success', case when (j->>'success')::boolean then 'OK' else 'KO '||coalesce(j->>'error','') end);
  j := spend_loyalty_points_interne(u, 40, acct, 'Essai récompense', oid);
  select count(*) into v from loyalty_points where order_id = oid and type = 'spent';
  rep := rep || format('7 second débit ignoré (1 débit) : %s %s | ', v, case when v = 1 then 'OK' else 'KO' end);
  select count(*) into v from loyalty_redemption where order_id = oid;
  select coalesce(max(product_name),'?') into procedure_check from loyalty_redemption where order_id = oid;
  rep := rep || format('8 historique écrit par la base : %s ligne (%s) %s | ', v, procedure_check, case when v = 1 then 'OK' else 'KO' end);
  select store_id::text = store::text into procedure_check from loyalty_points where order_id = oid and type = 'spent';
  rep := rep || format('9 débit noté sur le bon magasin : %s | ', case when procedure_check = 'true' then 'OK' else 'KO' end);

  -- 5. Annulation : gain retiré, 40 pts rendus une seule fois
  update orders set status = 'Annulée' where id = oid;
  select count(*) into v from loyalty_points where order_id = oid and kind = 'gain';
  select coalesce(sum(points),0) into v2 from loyalty_points where order_id = oid and kind = 'restitution';
  rep := rep || format('10 annulation : gain %s, rendu %s %s | ', v, v2, case when v = 0 and v2 = 40 then 'OK' else 'KO' end);
  update orders set status = 'Nouvelle' where id = oid;
  update orders set status = 'Annulée' where id = oid;
  select coalesce(sum(points),0) into v2 from loyalty_points where order_id = oid and kind = 'restitution';
  rep := rep || format('11 double annulation, rendu une fois : %s %s | ', v2, case when v2 = 40 then 'OK' else 'KO' end);
  select count(*) into v from loyalty_redemption where order_id = oid and cancelled_at is not null;
  rep := rep || format('12 historique marqué annulé : %s %s | ', v, case when v = 1 then 'OK' else 'KO' end);

  -- 6. Suppression : rien rendu en plus
  delete from orders where id = oid;
  select coalesce(sum(points),0) into v2 from loyalty_points where order_id = oid and kind = 'restitution';
  rep := rep || format('13 suppression, pas de double rendu : %s %s | ', v2, case when v2 = 40 then 'OK' else 'KO' end);
  select greatest(0, coalesce(sum(case when type='earned' then points else -points end),0)) into bal1
    from loyalty_points where user_id = u and restaurant_id = any(franchise_group_ids(store));
  rep := rep || format('14 solde client revenu à l''identique : %s → %s %s | ', bal0, bal1, case when bal0 = bal1 then 'OK' else 'KO' end);

  -- 7. Client non inscrit : 0 point
  insert into orders (restaurant_id, total_price, points_earned, is_paid, status, order_origin)
  values (store, 15, 30, true, 'En cours', 'caisse') returning id into gid;
  select points_earned into v from orders where id = gid;
  select count(*) into v2 from loyalty_points where order_id = gid;
  rep := rep || format('15 sans client : %s pts, %s gain %s | ', v, v2, case when v = 0 and v2 = 0 then 'OK' else 'KO' end);

  -- 8. Commande payée puis remboursée
  insert into orders (restaurant_id, user_id, profile_id, total_price, is_paid, status, order_origin)
  values (store, u, u, 10, true, 'En cours', 'app') returning id into gid;
  select coalesce(sum(points),0) into v from loyalty_points where order_id = gid and kind = 'gain';
  update orders set payment_status = 'refunded' where id = gid;
  select count(*) into v2 from loyalty_points where order_id = gid and kind = 'gain';
  rep := rep || format('16 payée directement 10 € → %s pts, remboursée → %s gain %s | ', v, v2, case when v = 20 and v2 = 0 then 'OK' else 'KO' end);

  -- 9. Seul et menu sur le même palier
  delete from loyalty_reward_product where tier_id = 31 and product_id = 1054;
  insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order) values (31, 1054, store, 90);
  insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order, formule) values (31, 1054, store, 91, 'menu');
  select string_agg(formule, '+' order by formule) into procedure_check from loyalty_reward_product where tier_id = 31 and product_id = 1054;
  rep := rep || format('17 même burger seul et menu : %s %s | ', procedure_check, case when procedure_check = 'menu+seul' then 'OK' else 'KO' end);
  begin
    insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order, formule) values (31, 1054, store, 92, 'menu');
    rep := rep || '18 doublon menu refusé : KO | ';
  exception when unique_violation then rep := rep || '18 doublon menu refusé : OK | ';
  end;
  begin
    insert into loyalty_reward_product (tier_id, product_id, restaurant_id, sort_order, formule) values (31, 1054, store, 93, 'maxi');
    rep := rep || '19 formule inconnue refusée : KO | ';
  exception when check_violation then rep := rep || '19 formule inconnue refusée : OK | ';
  end;
  select count(*) into v from loyalty_reward_product where formule = 'seul' and tier_id <> 31;
  rep := rep || format('20 anciens produits restés seul : %s | ', v);

  raise exception 'RAPPORT (tout est annulé) || %', rep;
end $$;
