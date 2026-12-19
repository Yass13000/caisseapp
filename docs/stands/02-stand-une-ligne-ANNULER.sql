begin;
drop trigger if exists trg_stands_sync on public.stands;
drop function if exists public.stand_sync_restaurants();
alter table public.stands drop column if exists restaurant_2;
commit;
