-- Retire les fonctions « Annuler / Modifier une commande payée ».
-- Les colonnes ajoutées sont gardées (elles portent l'historique des annulations déjà faites).
begin;
drop function if exists public.pos_cancel_paid_order(bigint, uuid, text, text, numeric, numeric, numeric);
drop function if exists public.pos_correct_paid_order(bigint, uuid, jsonb, numeric, jsonb, text);
drop function if exists public.pos_paid_order_lock(bigint, uuid);
-- La table order_corrections est gardée (historique des corrections déjà faites).
commit;
