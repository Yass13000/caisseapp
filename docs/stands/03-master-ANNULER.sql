begin;
drop function if exists public.master_stand(uuid, uuid, uuid, boolean);
drop function if exists public.master_franchise(uuid, uuid);
drop function if exists public.master_regroupement(uuid);
drop function if exists public.master_est_super_admin();
commit;
