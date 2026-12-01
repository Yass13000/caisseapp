-- =============================================================================
-- TICKETS CUISINE DES COMMANDES BORNE — à exécuter UNE FOIS dans Supabase > SQL Editor
-- =============================================================================
-- Une commande payée à la borne n'est jamais encaissée à la caisse : son ticket cuisine
-- ne sortait donc que si la borne avait sa propre imprimante.
-- Maintenant : à son arrivée, une commande borne déjà payée est marquée « ticket cuisine
-- à imprimer ». La caisse la réserve (une seule caisse y arrive) puis l'imprime.
-- Les commandes « payer au comptoir » ne sont pas concernées : la caisse imprime leur
-- ticket cuisine au moment de l'encaissement, comme avant.
-- Ajoute deux colonnes vides et un déclencheur. Ne modifie aucune commande existante.
-- Pour tout annuler : tickets-cuisine-borne-ANNULER.sql
-- =============================================================================

begin;

alter table public.orders add column if not exists kitchen_print_requested_at timestamptz;
alter table public.orders add column if not exists kitchen_printed_at timestamptz;

create or replace function public.orders_request_kitchen_print() returns trigger
language plpgsql as $$
begin
  if lower(coalesce(new.order_origin, '')) = 'borne'
     and coalesce(new.is_paid, false)
     and coalesce(new.status, '') not in ('Annulée', 'Prêt')   -- « Prêt » : boissons seules, rien à préparer
     and new.kitchen_printed_at is null then
    new.kitchen_print_requested_at := now();
  end if;
  return new;
exception when others then
  return new; -- jamais bloquer une commande
end $$;

-- « zz_ » : passe après les autres déclencheurs d'insertion (statut « Prêt » déjà posé)
drop trigger if exists zz_orders_request_kitchen_print on public.orders;
create trigger zz_orders_request_kitchen_print
  before insert on public.orders
  for each row execute function public.orders_request_kitchen_print();

create index if not exists orders_kitchen_print_pending_idx
  on public.orders (restaurant_id, kitchen_print_requested_at)
  where kitchen_printed_at is null and kitchen_print_requested_at is not null;

commit;
