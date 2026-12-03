-- Retire la liste des appareils autorisés (les associations par code à 8 chiffres restent).
begin;
drop function if exists public.device_trust_list(uuid);
drop function if exists public.device_trust_add(uuid, text, text, text, text);
drop function if exists public.device_trust_remove(uuid, text);
drop table if exists public.device_trust;
commit;
