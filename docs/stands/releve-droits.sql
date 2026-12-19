-- Comparaison des droits : pour chaque badge d'appareil et chaque compte admin, les commandes visibles
-- avec les nouvelles règles (stand) puis avec les règles d'origine. Les deux empreintes doivent être égales.
-- Rien n'est gardé : le bloc se termine par une erreur volontaire qui annule tout.
do $$
declare
  b record; n_sel bigint; s_sel numeric; acc text; res text := ''; v_max bigint; tour int; r record;
begin
  select max(id) into v_max from public.orders;
  for tour in 1..2 loop
    if tour = 2 then
      for r in select * from public.stand_sauvegarde_regles loop
        if r.schema_name = 'public' and r.policy_name = 'secu_store' then
          execute format('alter policy secu_store on public.orders using (%s)', r.qual);
        elsif r.schema_name = 'public' and r.policy_name = 'secu_store_upd' then
          execute format('alter policy secu_store_upd on public.orders using (%s) with check (%s)', r.qual, r.with_check);
        end if;
      end loop;
    end if;
    acc := '';
    for b in
      select 'badge' as kind, d.id::text as who, d.restaurant_id::text as resto,
             json_build_object('role', 'anon', 'device_id', d.id::text, 'device_resto', d.restaurant_id::text)::text as c, 'anon' as rl
      from public.device_badges d where not d.revoked
      union all
      select 'admin', p.id::text, p.restaurant_id::text, json_build_object('role', 'authenticated', 'sub', p.id::text)::text, 'authenticated'
      from public.profiles p where p.role in ('admin', 'user', 'super_admin')
      union all
      select 'anonyme', '-', '-', '{"role":"anon"}', 'anon'
      order by 1, 2, 3
    loop
      perform set_config('request.jwt.claims', b.c, true);
      perform set_config('request.jwt.claim.sub', coalesce(b.c::json ->> 'sub', ''), true);
      execute format('set local role %I', b.rl);
      select count(*), coalesce(sum(id % 1000003), 0) into n_sel, s_sel from public.orders where id <= v_max;
      reset role;
      acc := acc || b.kind || ':' || b.who || ':' || b.resto || '#' || n_sel || '/' || s_sel || ';';
    end loop;
    res := res || case when tour = 1 then 'NOUVELLES ' else ' ANCIENNES ' end || md5(acc)
               || ' (' || (length(acc) - length(replace(acc, ';', ''))) || ' comptes)';
  end loop;
  raise exception 'COMPARAISON %', res;
end $$;
