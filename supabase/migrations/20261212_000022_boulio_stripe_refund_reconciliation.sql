-- Phase 02H.6A: Stripe refund reconciliation for top-up orders.
-- Records cumulative refunds with event/refund idempotency, preserves original
-- payment amounts and supplier delivery evidence, and blocks new fulfillment
-- or recovery after any recorded refund. Does not create Stripe refunds.

alter table public.topup_orders
  add column if not exists refunded_amount_usd numeric(12, 2) not null default 0,
  add column if not exists refund_conflict text,
  add column if not exists last_refund_stripe_event_id text,
  add column if not exists last_refund_event_created bigint;

alter table public.topup_orders
  drop constraint if exists topup_orders_refunded_amount_usd_check;

alter table public.topup_orders
  add constraint topup_orders_refunded_amount_usd_check
  check (refunded_amount_usd >= 0 and refunded_amount_usd <= total_usd + 0.001);

comment on column public.topup_orders.refunded_amount_usd is
  'Cumulative Stripe refund amount in USD. Original total_usd is never reduced.';
comment on column public.topup_orders.refund_conflict is
  'Set when a refund arrives while supplier_status is pending/processing/successful.';

create table if not exists public.topup_payment_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.topup_orders (id),
  stripe_event_id text not null,
  stripe_refund_id text,
  stripe_payment_intent_id text not null,
  amount_usd numeric(12, 2) not null check (amount_usd > 0),
  currency text not null check (lower(currency) = 'usd'),
  cumulative_refunded_usd numeric(12, 2) not null check (cumulative_refunded_usd >= 0),
  stripe_event_created bigint,
  source text not null check (source in ('stripe_webhook', 'manual_reconcile')),
  created_at timestamptz not null default now(),
  unique (stripe_event_id)
);

create unique index if not exists topup_payment_refunds_stripe_refund_id_uidx
  on public.topup_payment_refunds (stripe_refund_id)
  where stripe_refund_id is not null;

create index if not exists topup_payment_refunds_order_id_idx
  on public.topup_payment_refunds (order_id);

alter table public.topup_payment_refunds enable row level security;

revoke all on table public.topup_payment_refunds from public, anon, authenticated;
grant select on table public.topup_payment_refunds to authenticated;
grant all on table public.topup_payment_refunds to service_role;

create policy topup_payment_refunds_select_own
  on public.topup_payment_refunds
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.topup_orders o
      where o.id = topup_payment_refunds.order_id
        and o.user_id = auth.uid()
    )
  );

-- Block first-time fulfillment claims after any refund.
create or replace function public.claim_topup_fulfillment(
  p_order_id uuid,
  p_supplier_reference text
)
returns table (
  id uuid,
  product_id uuid,
  carrier text,
  product_type text,
  product_name text,
  recipient_phone text,
  amount_usd numeric,
  service_fee_usd numeric,
  total_usd numeric,
  status text,
  payment_status text,
  supplier_status text,
  supplier_reference text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update public.topup_orders o
  set
    supplier_status = 'processing',
    status = case when o.status = 'paid' then 'processing' else o.status end,
    supplier_reference = p_supplier_reference,
    updated_at = now()
  where o.id = p_order_id
    and o.payment_status = 'paid'
    and coalesce(o.refunded_amount_usd, 0) = 0
    and o.supplier_status = 'not_sent'
    and o.supplier_reference is null
    and o.status <> 'completed'
  returning
    o.id, o.product_id, o.carrier, o.product_type, o.product_name, o.recipient_phone,
    o.amount_usd, o.service_fee_usd, o.total_usd, o.status, o.payment_status,
    o.supplier_status, o.supplier_reference;
end;
$$;

revoke all on function public.claim_topup_fulfillment(uuid, text) from public;
grant execute on function public.claim_topup_fulfillment(uuid, text) to service_role;

-- Block recovery claims after any refund.
create or replace function public.recover_topup_fulfillment(
  p_order_id uuid,
  p_expected_supplier_reference text,
  p_next_supplier_reference text
)
returns table (
  id uuid,
  product_id uuid,
  carrier text,
  product_type text,
  product_name text,
  recipient_phone text,
  amount_usd numeric,
  service_fee_usd numeric,
  total_usd numeric,
  status text,
  payment_status text,
  supplier_status text,
  supplier_reference text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_expected_supplier_reference is null or btrim(p_expected_supplier_reference) = '' then
    return;
  end if;

  if p_next_supplier_reference is null or btrim(p_next_supplier_reference) = '' then
    return;
  end if;

  return query
  update public.topup_orders o
  set
    supplier_status = 'processing',
    status = 'processing',
    supplier_reference = p_next_supplier_reference,
    updated_at = now()
  where o.id = p_order_id
    and o.payment_status = 'paid'
    and coalesce(o.refunded_amount_usd, 0) = 0
    and o.status in ('failed', 'processing')
    and o.status <> 'completed'
    and o.supplier_status in ('failed', 'pending')
    and o.supplier_status <> 'successful'
    and o.supplier_reference = p_expected_supplier_reference
  returning
    o.id, o.product_id, o.carrier, o.product_type, o.product_name, o.recipient_phone,
    o.amount_usd, o.service_fee_usd, o.total_usd, o.status, o.payment_status,
    o.supplier_status, o.supplier_reference;
end;
$$;

revoke all on function public.recover_topup_fulfillment(uuid, text, text) from public;
grant execute on function public.recover_topup_fulfillment(uuid, text, text) to service_role;

create or replace function public.apply_topup_stripe_refund(
  p_order_id uuid,
  p_stripe_event_id text,
  p_stripe_refund_id text,
  p_stripe_payment_intent_id text,
  p_amount_usd numeric,
  p_currency text,
  p_cumulative_refunded_usd numeric,
  p_stripe_event_created bigint,
  p_source text default 'stripe_webhook'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_existing public.topup_payment_refunds%rowtype;
  v_next numeric(12, 2);
  v_conflict text;
  v_payment_status text;
begin
  if p_stripe_event_id is null or btrim(p_stripe_event_id) = '' then
    return jsonb_build_object('result', 'invalid_event');
  end if;

  if lower(coalesce(p_currency, '')) <> 'usd' then
    return jsonb_build_object('result', 'currency_mismatch');
  end if;

  if p_amount_usd is null or p_amount_usd <= 0 then
    return jsonb_build_object('result', 'amount_invalid');
  end if;

  if p_source not in ('stripe_webhook', 'manual_reconcile') then
    return jsonb_build_object('result', 'invalid_source');
  end if;

  select *
  into v_existing
  from public.topup_payment_refunds
  where stripe_event_id = p_stripe_event_id
     or (p_stripe_refund_id is not null and stripe_refund_id = p_stripe_refund_id)
  limit 1;

  if found then
    select * into v_order from public.topup_orders where id = v_existing.order_id;
    return jsonb_build_object(
      'result', 'idempotent_replay',
      'order_id', v_existing.order_id,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
      'payment_status', v_order.payment_status,
      'refund_conflict', v_order.refund_conflict
    );
  end if;

  select *
  into v_order
  from public.topup_orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_order.stripe_payment_intent_id is distinct from p_stripe_payment_intent_id then
    return jsonb_build_object('result', 'payment_intent_mismatch');
  end if;

  if v_order.payment_status not in ('paid', 'refunded') then
    return jsonb_build_object('result', 'order_not_refundable', 'payment_status', v_order.payment_status);
  end if;

  -- Out-of-order cumulative snapshots that would shrink the recorded total are rejected.
  if p_stripe_event_created is not null
     and v_order.last_refund_event_created is not null
     and p_stripe_event_created < v_order.last_refund_event_created
     and p_cumulative_refunded_usd < coalesce(v_order.refunded_amount_usd, 0) then
    return jsonb_build_object('result', 'out_of_order_stale');
  end if;

  -- Prefer explicit cumulative when provided; otherwise add this refund once.
  if p_cumulative_refunded_usd is not null then
    v_next := greatest(coalesce(v_order.refunded_amount_usd, 0), p_cumulative_refunded_usd);
  else
    v_next := coalesce(v_order.refunded_amount_usd, 0) + p_amount_usd;
  end if;

  if v_next > v_order.total_usd + 0.001 then
    return jsonb_build_object(
      'result', 'refund_exceeds_payment',
      'total_usd', v_order.total_usd,
      'attempted_refunded_amount_usd', v_next
    );
  end if;

  if v_next = coalesce(v_order.refunded_amount_usd, 0) then
    insert into public.topup_payment_refunds (
      order_id, stripe_event_id, stripe_refund_id, stripe_payment_intent_id,
      amount_usd, currency, cumulative_refunded_usd, stripe_event_created, source
    ) values (
      v_order.id, p_stripe_event_id, nullif(btrim(coalesce(p_stripe_refund_id, '')), ''),
      p_stripe_payment_intent_id, p_amount_usd, lower(p_currency), v_next,
      p_stripe_event_created, p_source
    )
    on conflict (stripe_event_id) do nothing;

    return jsonb_build_object(
      'result', 'idempotent_replay',
      'order_id', v_order.id,
      'refunded_amount_usd', v_next,
      'payment_status', v_order.payment_status,
      'refund_conflict', v_order.refund_conflict
    );
  end if;

  v_conflict := case
    when v_order.supplier_status = 'successful' then 'supplier_delivered'
    when v_order.supplier_status in ('pending', 'processing') then 'supplier_pending'
    else null
  end;

  v_payment_status := case
    when v_next >= v_order.total_usd - 0.001 then 'refunded'
    else 'paid'
  end;

  update public.topup_orders
  set
    refunded_amount_usd = v_next,
    payment_status = v_payment_status,
    refund_conflict = coalesce(v_conflict, refund_conflict),
    last_refund_stripe_event_id = p_stripe_event_id,
    last_refund_event_created = coalesce(p_stripe_event_created, last_refund_event_created),
    updated_at = now()
  where id = v_order.id;

  insert into public.topup_payment_refunds (
    order_id, stripe_event_id, stripe_refund_id, stripe_payment_intent_id,
    amount_usd, currency, cumulative_refunded_usd, stripe_event_created, source
  ) values (
    v_order.id, p_stripe_event_id, nullif(btrim(coalesce(p_stripe_refund_id, '')), ''),
    p_stripe_payment_intent_id, p_amount_usd, lower(p_currency), v_next,
    p_stripe_event_created, p_source
  );

  return jsonb_build_object(
    'result', 'applied',
    'order_id', v_order.id,
    'refunded_amount_usd', v_next,
    'payment_status', v_payment_status,
    'refund_conflict', v_conflict,
    'supplier_status', v_order.supplier_status,
    'total_usd', v_order.total_usd
  );
end;
$$;

revoke all on function public.apply_topup_stripe_refund(uuid, text, text, text, numeric, text, numeric, bigint, text)
  from public, anon, authenticated;
grant execute on function public.apply_topup_stripe_refund(uuid, text, text, text, numeric, text, numeric, bigint, text)
  to service_role;

-- Safe repair for an already-completed Stripe refund. Never creates a Stripe refund.
create or replace function public.reconcile_existing_topup_refund(
  p_order_id uuid,
  p_stripe_payment_intent_id text,
  p_stripe_refund_id text,
  p_amount_usd numeric,
  p_currency text default 'usd',
  p_actor text default 'operator'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event_id text;
begin
  if p_actor is null or btrim(p_actor) = '' then
    return jsonb_build_object('result', 'unauthorized');
  end if;

  if p_stripe_refund_id is null or btrim(p_stripe_refund_id) = '' then
    return jsonb_build_object('result', 'refund_id_required');
  end if;

  v_event_id := 'manual-reconcile:' || btrim(p_stripe_refund_id);

  return public.apply_topup_stripe_refund(
    p_order_id,
    v_event_id,
    btrim(p_stripe_refund_id),
    p_stripe_payment_intent_id,
    p_amount_usd,
    p_currency,
    p_amount_usd,
    null,
    'manual_reconcile'
  );
end;
$$;

revoke all on function public.reconcile_existing_topup_refund(uuid, text, text, numeric, text, text)
  from public, anon, authenticated;
grant execute on function public.reconcile_existing_topup_refund(uuid, text, text, numeric, text, text)
  to service_role;
