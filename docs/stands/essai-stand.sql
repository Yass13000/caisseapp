-- Essai complet d'un stand sur deux restaurants fictifs. Tout est annulé à la fin (erreur volontaire).
-- Résultat attendu (20/12/2026) :
-- HORS_STAND Bxx compteur xx | NUMEROS B01 C02 B03 | STAND_DE_T2 Essai / BU null |
-- VISIBLES T2_voit_T1 2 / autre_badge_voit_stand 0 | ENCAISSE ok | APRES chez_T2 true session_T2 true num B01 |
-- DOUBLE deja_encaissee | INTRUS refuse STAND_DIFFERENT / INTRUS2 refuse STAND_INTERDIT
do $$
declare
  t1 uuid; t2 uuid; st uuid; s1 uuid; s2 uuid; b1 uuid := gen_random_uuid(); b2 uuid := gen_random_uuid(); bx uuid; bxr uuid;
  o1 bigint; o2 bigint; o3 bigint; ox bigint; n1 text; n2 text; n3 text; nx text; cx int; res text := ''; j jsonb; v int; vx int; v_rest uuid;
begin
  select id into v_rest from public.restaurants where name ilike 'Regal%' limit 1;
  insert into public.orders (restaurant_id, status, is_paid, total_price, order_origin, payment_method)
    values (v_rest, 'Annulée', false, 1, 'borne', 'counter') returning id, order_number into ox, nx;
  select current_number into cx from public.restaurant_order_counters where restaurant_id = v_rest;
  res := res || 'HORS_STAND ' || nx || ' compteur ' || cx || ' | ';

  insert into public.restaurants (name) values ('ESSAI STAND 1') returning id into t1;
  insert into public.restaurants (name) values ('ESSAI STAND 2') returning id into t2;
  insert into public.secu_stores (restaurant_id, actif) values (t1, true), (t2, true);
  insert into public.stands (nom, restaurant_hote, actif) values ('Essai', t1, true) returning id into st;
  insert into public.stand_restaurants values (st, t1), (st, t2);
  insert into public.device_badges (id, restaurant_id, app, secret_hash, revoked) values (b1, t1, 'caisse', 'x', false), (b2, t2, 'caisse', 'x', false);
  insert into public.cash_sessions (restaurant_id, status, opened_at) values (t1, 'OPEN', now() - interval '1 hour') returning id into s1;

  insert into public.orders (restaurant_id, status, is_paid, total_price, order_origin, payment_method)
    values (t1, 'Nouvelle', false, 10, 'borne', 'counter') returning id, order_number into o1, n1;
  insert into public.orders (restaurant_id, status, is_paid, total_price, order_origin, payment_method)
    values (t2, 'Nouvelle', true, 12, 'caisse', 'Espèces') returning id, order_number into o2, n2;
  insert into public.cash_sessions (restaurant_id, status, opened_at) values (t2, 'OPEN', now()) returning id into s2;
  insert into public.orders (restaurant_id, status, is_paid, total_price, order_origin, payment_method)
    values (t1, 'Nouvelle', false, 8, 'borne', 'counter') returning id, order_number into o3, n3;
  res := res || 'NUMEROS ' || n1 || ' ' || n2 || ' ' || n3 || ' | ';
  res := res || 'STAND_DE_T2 ' || coalesce(public.stand_du_restaurant(t2) ->> 'nom', 'null') || ' / BU '
             || coalesce(public.stand_du_restaurant('6e6d0d08-9a6a-4c25-b98c-bf40a69c912f') ->> 'nom', 'null') || ' | ';

  perform set_config('request.jwt.claims', json_build_object('role','anon','device_id',b2::text,'device_resto',t2::text)::text, true);
  set local role anon;
  select count(*) into v from public.orders where restaurant_id = t1;
  reset role;
  select id, restaurant_id into bx, bxr from public.device_badges where not revoked and restaurant_id = '6e6d0d08-9a6a-4c25-b98c-bf40a69c912f' limit 1;
  perform set_config('request.jwt.claims', json_build_object('role','anon','device_id',bx::text,'device_resto',bxr::text)::text, true);
  set local role anon;
  select count(*) into vx from public.orders where restaurant_id in (t1, t2);
  reset role;
  res := res || 'VISIBLES T2_voit_T1 ' || v || ' / autre_badge_voit_stand ' || vx || ' | ';

  perform set_config('request.jwt.claims', json_build_object('role','anon','device_id',b2::text,'device_resto',t2::text)::text, true);
  j := public.stand_encaisser(o1, t2, '{"is_paid":true,"payment_status":"paid","payment_method":"Espèces","cash_amount":10,"staff_name":"Essai"}');
  res := res || 'ENCAISSE ' || j::text || ' | ';
  select 'chez_T2 ' || (restaurant_id = t2)::text || ' session_T2 ' || (session_id = s2)::text || ' num ' || order_number
         || ' pay ' || payment_method || ' paye ' || is_paid::text into n1 from public.orders where id = o1;
  res := res || 'APRES ' || n1 || ' trace ' || (select count(*) from public.stand_encaissements where order_id = o1) || ' | ';

  perform set_config('request.jwt.claims', json_build_object('role','anon','device_id',b1::text,'device_resto',t1::text)::text, true);
  j := public.stand_encaisser(o1, t1, '{"is_paid":true,"payment_method":"Carte bancaire"}');
  res := res || 'DOUBLE ' || (j ->> 'raison') || ' | ';

  perform set_config('request.jwt.claims', json_build_object('role','anon','device_id',bx::text,'device_resto',bxr::text)::text, true);
  begin
    j := public.stand_encaisser(o3, bxr, '{"is_paid":true}');
    res := res || 'INTRUS ' || j::text;
  exception when others then res := res || 'INTRUS refuse ' || sqlerrm;
  end;
  begin
    j := public.stand_encaisser(o3, t2, '{"is_paid":true}');
    res := res || ' / INTRUS2 ' || j::text;
  exception when others then res := res || ' / INTRUS2 refuse ' || sqlerrm;
  end;
  raise exception 'ESSAI %', res;
end $$;
