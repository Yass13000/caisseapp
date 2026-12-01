-- Retire l'impression des tickets cuisine borne par la caisse (les colonnes sont gardées).
begin;
drop trigger if exists zz_orders_request_kitchen_print on public.orders;
drop function if exists public.orders_request_kitchen_print();
drop index if exists public.orders_kitchen_print_pending_idx;
commit;
