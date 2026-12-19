-- Un stand = une ligne dans la table « stands » de Supabase :
--   nom · restaurant_hote (la borne, les cartes de la borne) · restaurant_2 · actif (case à cocher)
-- La liste des restaurants du stand (stand_restaurants) se remplit toute seule depuis cette ligne.
-- Décocher « actif » : tout redevient comme avant pour ces deux restaurants.
-- Annulation : 02-stand-une-ligne-ANNULER.sql

begin;

alter table public.stands add column if not exists restaurant_2 uuid references public.restaurants(id);

create or replace function public.stand_sync_restaurants()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.restaurant_2 is not null and new.restaurant_2 = new.restaurant_hote then
    raise exception 'Le restaurant 2 doit être différent du restaurant hôte';
  end if;
  delete from public.stand_restaurants where stand_id = new.id;
  insert into public.stand_restaurants (stand_id, restaurant_id) values (new.id, new.restaurant_hote);
  if new.restaurant_2 is not null then
    insert into public.stand_restaurants (stand_id, restaurant_id) values (new.id, new.restaurant_2);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_stands_sync on public.stands;
create trigger trg_stands_sync
  after insert or update of restaurant_hote, restaurant_2 on public.stands
  for each row execute function public.stand_sync_restaurants();

commit;
