-- Suivi fidélité : en franchise, seul le gérant principal (master) ou le super admin le voit.
-- Restaurant seul : tous ses admins le voient. Même règle que la modification (fidelite_peut_modifier).
-- Seul le contrôle d'accès de fidelite_tableau change ; les calculs restent identiques.
do $maj$
declare
  v_def text := pg_get_functiondef('public.fidelite_tableau(uuid, boolean, timestamptz, timestamptz)'::regprocedure);
  v_new text;
begin
  v_new := replace(replace(v_def, 'public.is_admin_of(v_account)', 'public.fidelite_peut_modifier(v_account)'),
                   'public.is_admin_of(p_restaurant_id)', 'public.fidelite_peut_modifier(p_restaurant_id)');
  if v_new not like '%fidelite_peut_modifier(v_account)%' or v_new not like '%fidelite_peut_modifier(p_restaurant_id)%' then
    raise exception 'Contrôle d''accès introuvable : rien n''est modifié';
  end if;
  execute v_new;
end $maj$;

-- RETOUR : même bloc en remplaçant fidelite_peut_modifier par is_admin_of
