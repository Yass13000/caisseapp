-- =============================================================================
-- COMMANDES PAYÉES : ANNULER / MODIFIER — à exécuter UNE FOIS dans Supabase > SQL Editor
-- =============================================================================
-- Règle : une vente encaissée n'est jamais effacée ni réécrite sans trace.
--  • Annuler  : la commande passe « Annulée », non payée (remboursée), avec motif,
--               montant et moyen de remboursement, qui et quand.
--  • Modifier : l'état d'origine est gardé dans « order_corrections », la commande
--               reçoit son nouveau contenu ; seul l'écart d'argent est encaissé ou rendu.
-- Uniquement pour les commandes de la session de caisse OUVERTE (jamais après le Z).
-- Tout se fait dans une seule transaction, ligne verrouillée (deux caisses en même
-- temps : la seconde est refusée).
-- Ajoute des colonnes (vides), une table de corrections et deux fonctions. Ne modifie ni ne supprime aucune donnée.
-- Pour tout annuler : commandes-payees-correction-ANNULER.sql
-- =============================================================================

begin;

alter table public.orders add column if not exists cancelled_at timestamptz;
alter table public.orders add column if not exists cancel_reason text;
alter table public.orders add column if not exists cancelled_by text;
alter table public.orders add column if not exists refund_amount numeric;
alter table public.orders add column if not exists refund_method text;
alter table public.orders add column if not exists replaced_order_id bigint;
alter table public.orders add column if not exists corrected_at timestamptz;
alter table public.orders add column if not exists correction_note text;

-- Contrôles communs : commande du restaurant, payée, non annulée, session ouverte
create or replace function public.pos_paid_order_lock(p_order_id bigint, p_restaurant_id uuid)
returns public.orders language plpgsql security definer set search_path = public as $$
declare v public.orders;
begin
  select * into v from public.orders where id = p_order_id for update;
  if v.id is null then raise exception 'INTROUVABLE'; end if;
  if v.restaurant_id is distinct from p_restaurant_id then raise exception 'AUTRE_RESTAURANT'; end if;
  if v.status = 'Annulée' then raise exception 'DEJA_ANNULEE'; end if;
  if not coalesce(v.is_paid, false) then raise exception 'NON_PAYEE'; end if;
  if v.session_id is null or not exists (
    select 1 from public.cash_sessions s
    where s.id = v.session_id and upper(s.status) = 'OPEN' and s.closed_at is null
  ) then raise exception 'SESSION_CLOSE'; end if;
  return v;
end $$;

-- ── Annuler une commande payée ───────────────────────────────────────────────
create or replace function public.pos_cancel_paid_order(
  p_order_id bigint, p_restaurant_id uuid, p_reason text, p_staff text,
  p_refund_cash numeric, p_refund_card numeric, p_refund_other numeric
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v public.orders;
  v_total numeric;
  v_refund numeric;
  v_label text;
  v_user uuid;
  v_item jsonb;
  v_restore int := 0;
  v_balance int;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'MOTIF_MANQUANT'; end if;
  if coalesce(p_refund_cash, 0) < 0 or coalesce(p_refund_card, 0) < 0 or coalesce(p_refund_other, 0) < 0 then
    raise exception 'MONTANT_INVALIDE';
  end if;
  v := public.pos_paid_order_lock(p_order_id, p_restaurant_id);
  v_total := round(coalesce(v.total_price, 0)::numeric, 2);
  v_refund := round(coalesce(p_refund_cash, 0) + coalesce(p_refund_card, 0) + coalesce(p_refund_other, 0), 2);
  -- On rembourse exactement ce qui a été encaissé
  if abs(v_refund - v_total) > 0.01 then raise exception 'MONTANT_INVALIDE'; end if;

  v_label := nullif(concat_ws(' + ',
    case when coalesce(p_refund_cash, 0) > 0 then 'Espèces ' || to_char(p_refund_cash, 'FM999990.00') end,
    case when coalesce(p_refund_card, 0) > 0 then 'CB ' || to_char(p_refund_card, 'FM999990.00') end,
    case when coalesce(p_refund_other, 0) > 0 then 'TR ' || to_char(p_refund_other, 'FM999990.00') end), '');

  update public.orders set
    status = 'Annulée',
    is_paid = false,
    payment_status = 'refunded',
    cancelled_at = now(),
    cancel_reason = left(trim(p_reason), 120),
    cancelled_by = nullif(left(trim(coalesce(p_staff, '')), 60), ''),
    refund_amount = v_refund,
    refund_method = v_label
  where id = v.id;

  -- Fidélité : points gagnés retirés, points dépensés en récompenses rendus (jamais bloquant)
  begin
    v_user := coalesce(v.user_id, v.profile_id);
    if v_user is not null then
      delete from public.loyalty_points where order_id = v.id and type = 'earned';
      if jsonb_typeof(v.order_details) = 'array' then
        for v_item in select * from jsonb_array_elements(v.order_details) loop
          if coalesce((v_item->>'isReward')::boolean, (v_item->>'is_reward')::boolean, false) then
            v_restore := v_restore + coalesce((v_item->>'rewardPoints')::int, (v_item->>'reward_points')::int, (v_item->>'points_cost')::int, 0)
                                   * coalesce((v_item->>'quantity')::int, 1);
          end if;
        end loop;
      end if;
      if v_restore > 0 then
        insert into public.loyalty_points (user_id, restaurant_id, points, type, order_id, description, created_at)
        values (v_user, v.restaurant_id, v_restore, 'earned', null,
                'Restitution points (annulation commande #' || coalesce(v.order_number, v.id::text) || ')', now());
      end if;
      select greatest(0, coalesce(sum(case when type = 'earned' then points else -points end), 0)) into v_balance
      from public.loyalty_points where user_id = v_user and restaurant_id = v.restaurant_id;
      update public.profiles set loyalty_points = v_balance, updated_at = now()
      where id = v_user and restaurant_id = v.restaurant_id;
    end if;
  exception when others then
    raise warning 'Fidélité non ajustée pour la commande % : %', v.id, sqlerrm;
  end;

  return jsonb_build_object('ok', true, 'order_number', v.order_number, 'refund', v_refund, 'refund_method', v_label, 'status', v.status);
end $$;

-- ── Modifier une commande payée ──────────────────────────────────────────────
-- L'état d'origine est gardé dans « order_corrections » (jamais une 2e commande dans
-- « orders » : pas de doublon en cuisine, sur l'appli client, chez les livreurs…).
create table if not exists public.order_corrections (
  id bigserial primary key,
  order_id bigint not null,
  restaurant_id uuid not null,
  created_at timestamptz not null default now(),
  staff_name text,
  old_total numeric,
  new_total numeric,
  old_payment_method text,
  new_payment_method text,
  old_details jsonb,
  note text,
  old_order jsonb
);
create index if not exists order_corrections_order_idx on public.order_corrections (order_id);
alter table public.order_corrections enable row level security;
drop policy if exists "order_corrections_select" on public.order_corrections;
create policy "order_corrections_select" on public.order_corrections for select using (true);
-- Écriture uniquement par la fonction ci-dessous (aucune écriture directe possible)
revoke insert, update, delete, truncate on public.order_corrections from anon, authenticated;
grant select on public.order_corrections to anon, authenticated;

-- p_new : order_details, total_price, payment_method, cash_amount, order_type_id,
--         delivery_fee, comment, status, note
create or replace function public.pos_correct_paid_order(
  p_order_id bigint, p_restaurant_id uuid,
  p_expected_details jsonb, p_expected_total numeric,
  p_new jsonb, p_staff text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v public.orders;
  v_new_total numeric;
  v_corr_id bigint;
begin
  v := public.pos_paid_order_lock(p_order_id, p_restaurant_id);
  if coalesce(v.discount_amount, 0) > 0 or coalesce(v.payment_method, '') ilike 'offert%' then
    raise exception 'REMISE';
  end if;
  -- La commande n'a pas changé depuis son chargement dans la caisse
  if v.order_details is distinct from p_expected_details
     or abs(round(coalesce(v.total_price, 0)::numeric, 2) - round(coalesce(p_expected_total, 0), 2)) > 0.01 then
    raise exception 'MODIFIEE_AILLEURS';
  end if;
  if jsonb_typeof(p_new->'order_details') <> 'array' or jsonb_array_length(p_new->'order_details') = 0 then
    raise exception 'PANIER_VIDE';
  end if;
  v_new_total := round((p_new->>'total_price')::numeric, 2);
  if v_new_total is null or v_new_total < 0 then raise exception 'MONTANT_INVALIDE'; end if;
  if coalesce(trim(p_new->>'payment_method'), '') = '' then raise exception 'MONTANT_INVALIDE'; end if;

  -- 1. Trace de la commande telle qu'encaissée
  insert into public.order_corrections (order_id, restaurant_id, staff_name, old_total, new_total,
    old_payment_method, new_payment_method, old_details, note, old_order)
  values (v.id, v.restaurant_id, nullif(left(trim(coalesce(p_staff, '')), 60), ''),
    round(coalesce(v.total_price, 0)::numeric, 2), v_new_total,
    v.payment_method, left(p_new->>'payment_method', 50), v.order_details,
    left(nullif(p_new->>'note', ''), 200), to_jsonb(v))
  returning id into v_corr_id;

  -- 2. Nouveau contenu (même commande : même numéro, même suivi)
  update public.orders set
    order_details = p_new->'order_details',
    total_price = v_new_total,
    payment_method = left(p_new->>'payment_method', 50),
    cash_amount = coalesce((p_new->>'cash_amount')::numeric, 0),
    order_type_id = coalesce(nullif(p_new->>'order_type_id', '')::uuid, v.order_type_id),
    delivery_fee = coalesce((p_new->>'delivery_fee')::numeric, v.delivery_fee),
    comment = case when p_new ? 'comment' then nullif(p_new->>'comment', '') else v.comment end,
    status = coalesce(nullif(p_new->>'status', ''), v.status),
    corrected_at = now(),
    correction_note = left(nullif(p_new->>'note', ''), 200)
  where id = v.id;

  return jsonb_build_object('ok', true, 'order_number', v.order_number, 'correction_id', v_corr_id,
                            'old_total', round(coalesce(v.total_price, 0)::numeric, 2), 'new_total', v_new_total);
end $$;

revoke all on function public.pos_paid_order_lock(bigint, uuid) from public, anon, authenticated;
grant execute on function public.pos_cancel_paid_order(bigint, uuid, text, text, numeric, numeric, numeric) to anon, authenticated;
grant execute on function public.pos_correct_paid_order(bigint, uuid, jsonb, numeric, jsonb, text) to anon, authenticated;

commit;
