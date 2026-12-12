-- Phase 02H.6A: Stripe refund reconciliation for top-up orders.
-- Authoritative accounting is a deduplicated ledger of successful Stripe refunds
-- (unique stripe_refund_id). Order.refunded_amount_usd is always the ledger sum
-- computed inside the locked order transaction. charge.refunded snapshots must
-- expand into individual refund IDs — they never add a second cumulative total.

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
  'Authoritative cumulative refund = sum(topup_payment_refunds.amount_usd). Original total_usd is never reduced.';
comment on column public.topup_orders.refund_conflict is
  'Set when a refund arrives while supplier_status is pending/processing/successful.';

create table if not exists public.topup_payment_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.topup_orders (id),
  stripe_event_id text not null,
  stripe_refund_id text not null,
  stripe_payment_intent_id text not null,
  amount_usd numeric(12, 2) not null check (amount_usd > 0),
  currency text not null check (lower(currency) = 'usd'),
  stripe_event_created bigint,
  source text not null check (source in ('stripe_webhook', 'manual_reconcile')),
  actor text,
  created_at timestamptz not null default now(),
  unique (stripe_event_id),
  unique (stripe_refund_id)
);

create index if not exists topup_payment_refunds_order_id_idx
  on public.topup_payment_refunds (order_id);

alter table public.topup_payment_refunds enable row level security;

revoke all on table public.topup_payment_refunds from public, anon, authenticated;
grant select on table public.topup_payment_refunds to authenticated;
grant all on table public.topup_payment_refunds to service_role;

drop policy if exists topup_payment_refunds_select_own on public.topup_payment_refunds;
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

-- Durable holding area when a refund webhook arrives before payment confirmation.
create table if not exists public.topup_pending_stripe_refunds (
  id uuid primary key default gen_random_uuid(),
  stripe_event_id text not null unique,
  stripe_refund_id text not null unique,
  stripe_payment_intent_id text not null,
  amount_usd numeric(12, 2) not null check (amount_usd > 0),
  currency text not null check (lower(currency) = 'usd'),
  stripe_event_created bigint,
  payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists topup_pending_stripe_refunds_pi_idx
  on public.topup_pending_stripe_refunds (stripe_payment_intent_id);

alter table public.topup_pending_stripe_refunds enable row level security;
revoke all on table public.topup_pending_stripe_refunds from public, anon, authenticated;
grant all on table public.topup_pending_stripe_refunds to service_role;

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

-- Drop prior cumulative-parameter signature if a previous 02H.6A draft was applied.
drop function if exists public.apply_topup_stripe_refund(uuid, text, text, text, numeric, text, numeric, bigint, text);
drop function if exists public.apply_topup_stripe_refund(uuid, text, text, text, numeric, text, bigint, text, text);

-- Insert one successful Stripe refund into the ledger and recompute the order total
-- under the order row lock. Never mixes cumulative charge snapshots with increments.
create or replace function public.apply_topup_stripe_refund(
  p_order_id uuid,
  p_stripe_event_id text,
  p_stripe_refund_id text,
  p_stripe_payment_intent_id text,
  p_amount_usd numeric,
  p_currency text,
  p_stripe_event_created bigint default null,
  p_source text default 'stripe_webhook',
  p_actor text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_existing_event public.topup_payment_refunds%rowtype;
  v_existing_refund public.topup_payment_refunds%rowtype;
  v_next numeric(12, 2);
  v_conflict text;
  v_payment_status text;
begin
  if p_stripe_event_id is null or btrim(p_stripe_event_id) = '' then
    return jsonb_build_object('result', 'invalid_event');
  end if;

  if p_stripe_refund_id is null or btrim(p_stripe_refund_id) = '' then
    return jsonb_build_object('result', 'refund_id_required');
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

  if p_source = 'manual_reconcile' and (p_actor is null or btrim(p_actor) = '') then
    return jsonb_build_object('result', 'unauthorized');
  end if;

  -- Lock the order first so concurrent partials serialize on one row.
  select *
  into v_order
  from public.topup_orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  select * into v_existing_event
  from public.topup_payment_refunds
  where stripe_event_id = btrim(p_stripe_event_id);

  if found then
    return jsonb_build_object(
      'result', 'idempotent_replay',
      'order_id', v_order.id,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
      'payment_status', v_order.payment_status,
      'refund_conflict', v_order.refund_conflict,
      'stripe_refund_id', v_existing_event.stripe_refund_id
    );
  end if;

  select * into v_existing_refund
  from public.topup_payment_refunds
  where stripe_refund_id = btrim(p_stripe_refund_id);

  if found then
    return jsonb_build_object(
      'result', 'idempotent_replay',
      'order_id', v_order.id,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
      'payment_status', v_order.payment_status,
      'refund_conflict', v_order.refund_conflict,
      'stripe_refund_id', v_existing_refund.stripe_refund_id
    );
  end if;

  if v_order.stripe_payment_intent_id is distinct from p_stripe_payment_intent_id then
    return jsonb_build_object('result', 'payment_intent_mismatch');
  end if;

  if v_order.payment_status not in ('paid', 'refunded') then
    return jsonb_build_object('result', 'payment_not_confirmed', 'payment_status', v_order.payment_status);
  end if;

  if coalesce(v_order.refunded_amount_usd, 0) + p_amount_usd > v_order.total_usd + 0.001 then
    return jsonb_build_object(
      'result', 'refund_exceeds_payment',
      'total_usd', v_order.total_usd,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
      'attempted_amount_usd', p_amount_usd
    );
  end if;

  insert into public.topup_payment_refunds (
    order_id, stripe_event_id, stripe_refund_id, stripe_payment_intent_id,
    amount_usd, currency, stripe_event_created, source, actor
  ) values (
    v_order.id,
    btrim(p_stripe_event_id),
    btrim(p_stripe_refund_id),
    p_stripe_payment_intent_id,
    p_amount_usd,
    lower(p_currency),
    p_stripe_event_created,
    p_source,
    nullif(btrim(coalesce(p_actor, '')), '')
  );

  select coalesce(sum(amount_usd), 0)
  into v_next
  from public.topup_payment_refunds
  where order_id = v_order.id;

  if v_next > v_order.total_usd + 0.001 then
    raise exception 'refund ledger exceeds payment for order %', v_order.id;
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
    last_refund_stripe_event_id = btrim(p_stripe_event_id),
    last_refund_event_created = coalesce(p_stripe_event_created, last_refund_event_created),
    updated_at = now()
  where id = v_order.id;

  return jsonb_build_object(
    'result', 'applied',
    'order_id', v_order.id,
    'refunded_amount_usd', v_next,
    'payment_status', v_payment_status,
    'refund_conflict', v_conflict,
    'supplier_status', v_order.supplier_status,
    'total_usd', v_order.total_usd,
    'stripe_refund_id', btrim(p_stripe_refund_id)
  );
end;
$$;

revoke all on function public.apply_topup_stripe_refund(uuid, text, text, text, numeric, text, bigint, text, text)
  from public, anon, authenticated;
grant execute on function public.apply_topup_stripe_refund(uuid, text, text, text, numeric, text, bigint, text, text)
  to service_role;

-- Hold a refund event until the matching payment is confirmed.
create or replace function public.queue_pending_topup_stripe_refund(
  p_stripe_event_id text,
  p_stripe_refund_id text,
  p_stripe_payment_intent_id text,
  p_amount_usd numeric,
  p_currency text,
  p_stripe_event_created bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_stripe_event_id is null or btrim(p_stripe_event_id) = ''
     or p_stripe_refund_id is null or btrim(p_stripe_refund_id) = '' then
    return jsonb_build_object('result', 'invalid_event');
  end if;

  if lower(coalesce(p_currency, '')) <> 'usd' or p_amount_usd is null or p_amount_usd <= 0 then
    return jsonb_build_object('result', 'amount_invalid');
  end if;

  insert into public.topup_pending_stripe_refunds (
    stripe_event_id, stripe_refund_id, stripe_payment_intent_id, amount_usd, currency, stripe_event_created
  ) values (
    btrim(p_stripe_event_id), btrim(p_stripe_refund_id), p_stripe_payment_intent_id,
    p_amount_usd, lower(p_currency), p_stripe_event_created
  )
  on conflict do nothing;

  return jsonb_build_object('result', 'queued', 'stripe_refund_id', btrim(p_stripe_refund_id));
end;
$$;

revoke all on function public.queue_pending_topup_stripe_refund(text, text, text, numeric, text, bigint)
  from public, anon, authenticated;
grant execute on function public.queue_pending_topup_stripe_refund(text, text, text, numeric, text, bigint)
  to service_role;

-- Serialize refund apply/queue with payment confirmation for one PaymentIntent.
create or replace function public.lock_topup_refund_payment_intent(
  p_stripe_payment_intent_id text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_stripe_payment_intent_id is null or btrim(p_stripe_payment_intent_id) = '' then
    return;
  end if;
  perform pg_advisory_xact_lock(871001, hashtext(btrim(p_stripe_payment_intent_id)));
end;
$$;

revoke all on function public.lock_topup_refund_payment_intent(text) from public, anon, authenticated;
grant execute on function public.lock_topup_refund_payment_intent(text) to service_role;

-- Atomic apply-or-queue: under the PaymentIntent advisory lock + order row lock,
-- either apply to the ledger or durable-queue so confirm_topup_payment cannot
-- drain past a concurrent refund and leave the order fulfillable.
create or replace function public.apply_or_queue_topup_stripe_refund(
  p_order_id uuid,
  p_stripe_event_id text,
  p_stripe_refund_id text,
  p_stripe_payment_intent_id text,
  p_amount_usd numeric,
  p_currency text,
  p_stripe_event_created bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_existing_event public.topup_payment_refunds%rowtype;
  v_existing_refund public.topup_payment_refunds%rowtype;
  v_pending public.topup_pending_stripe_refunds%rowtype;
  v_applied jsonb;
begin
  if p_stripe_payment_intent_id is null or btrim(p_stripe_payment_intent_id) = '' then
    return jsonb_build_object('result', 'payment_intent_required');
  end if;

  if p_stripe_event_id is null or btrim(p_stripe_event_id) = ''
     or p_stripe_refund_id is null or btrim(p_stripe_refund_id) = '' then
    return jsonb_build_object('result', 'invalid_event');
  end if;

  if lower(coalesce(p_currency, '')) <> 'usd' or p_amount_usd is null or p_amount_usd <= 0 then
    return jsonb_build_object('result', 'amount_invalid');
  end if;

  perform public.lock_topup_refund_payment_intent(p_stripe_payment_intent_id);

  select * into v_existing_event
  from public.topup_payment_refunds
  where stripe_event_id = btrim(p_stripe_event_id);

  if found then
    select * into v_order from public.topup_orders where id = v_existing_event.order_id;
    return jsonb_build_object(
      'result', 'idempotent_replay',
      'order_id', v_existing_event.order_id,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
      'payment_status', v_order.payment_status,
      'stripe_refund_id', v_existing_event.stripe_refund_id
    );
  end if;

  select * into v_existing_refund
  from public.topup_payment_refunds
  where stripe_refund_id = btrim(p_stripe_refund_id);

  if found then
    select * into v_order from public.topup_orders where id = v_existing_refund.order_id;
    return jsonb_build_object(
      'result', 'idempotent_replay',
      'order_id', v_existing_refund.order_id,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
      'payment_status', v_order.payment_status,
      'stripe_refund_id', v_existing_refund.stripe_refund_id
    );
  end if;

  if p_order_id is not null then
    select * into v_order from public.topup_orders where id = p_order_id for update;
    if not found then
      return jsonb_build_object('result', 'not_found');
    end if;
  else
    select * into v_order
    from public.topup_orders
    where stripe_payment_intent_id = btrim(p_stripe_payment_intent_id)
    for update;
  end if;

  if found then
    if v_order.stripe_payment_intent_id is not null
       and v_order.stripe_payment_intent_id is distinct from btrim(p_stripe_payment_intent_id) then
      return jsonb_build_object('result', 'payment_intent_mismatch', 'order_id', v_order.id);
    end if;

    if v_order.payment_status in ('paid', 'refunded') then
      v_applied := public.apply_topup_stripe_refund(
        v_order.id,
        btrim(p_stripe_event_id),
        btrim(p_stripe_refund_id),
        btrim(p_stripe_payment_intent_id),
        p_amount_usd,
        p_currency,
        p_stripe_event_created,
        'stripe_webhook',
        null
      );
      return v_applied;
    end if;
  end if;

  insert into public.topup_pending_stripe_refunds (
    stripe_event_id, stripe_refund_id, stripe_payment_intent_id, amount_usd, currency, stripe_event_created
  ) values (
    btrim(p_stripe_event_id), btrim(p_stripe_refund_id), btrim(p_stripe_payment_intent_id),
    p_amount_usd, lower(p_currency), p_stripe_event_created
  )
  on conflict do nothing;

  select * into v_pending
  from public.topup_pending_stripe_refunds
  where stripe_refund_id = btrim(p_stripe_refund_id);

  return jsonb_build_object(
    'result', 'queued',
    'order_id', v_order.id,
    'payment_status', v_order.payment_status,
    'stripe_refund_id', btrim(p_stripe_refund_id),
    'pending_id', v_pending.id
  );
end;
$$;

revoke all on function public.apply_or_queue_topup_stripe_refund(uuid, text, text, text, numeric, text, bigint)
  from public, anon, authenticated;
grant execute on function public.apply_or_queue_topup_stripe_refund(uuid, text, text, text, numeric, text, bigint)
  to service_role;

create or replace function public.drain_pending_topup_stripe_refunds(
  p_order_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_pending record;
  v_last jsonb;
  v_count integer := 0;
begin
  select * into v_order from public.topup_orders where id = p_order_id for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_order.stripe_payment_intent_id is null then
    return jsonb_build_object('result', 'intent_unbound');
  end if;

  perform public.lock_topup_refund_payment_intent(v_order.stripe_payment_intent_id);

  -- Re-read after advisory lock so a concurrent apply_or_queue cannot race past drain.
  select * into v_order from public.topup_orders where id = p_order_id for update;

  for v_pending in
    select *
    from public.topup_pending_stripe_refunds
    where stripe_payment_intent_id = v_order.stripe_payment_intent_id
    order by created_at asc
    for update
  loop
    v_last := public.apply_topup_stripe_refund(
      v_order.id,
      v_pending.stripe_event_id,
      v_pending.stripe_refund_id,
      v_pending.stripe_payment_intent_id,
      v_pending.amount_usd,
      v_pending.currency,
      v_pending.stripe_event_created,
      'stripe_webhook',
      null
    );
    if v_last->>'result' in ('applied', 'idempotent_replay') then
      delete from public.topup_pending_stripe_refunds where id = v_pending.id;
      v_count := v_count + 1;
    end if;
  end loop;

  select * into v_order from public.topup_orders where id = p_order_id;

  return jsonb_build_object(
    'result', 'drained',
    'applied_count', v_count,
    'order_id', v_order.id,
    'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
    'payment_status', v_order.payment_status
  );
end;
$$;

revoke all on function public.drain_pending_topup_stripe_refunds(uuid) from public, anon, authenticated;
grant execute on function public.drain_pending_topup_stripe_refunds(uuid) to service_role;

-- Safe repair for an already-completed Stripe refund. Never creates a Stripe refund.
-- Each call records one verified refund ID; multiple partials accumulate via the ledger sum.
create or replace function public.reconcile_existing_topup_refund(
  p_order_id uuid,
  p_stripe_payment_intent_id text,
  p_stripe_refund_id text,
  p_amount_usd numeric,
  p_currency text default 'usd',
  p_actor text default null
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

  if p_stripe_payment_intent_id is null or btrim(p_stripe_payment_intent_id) = '' then
    return jsonb_build_object('result', 'payment_intent_required');
  end if;

  v_event_id := 'manual-reconcile:' || btrim(p_stripe_refund_id);

  return public.apply_topup_stripe_refund(
    p_order_id,
    v_event_id,
    btrim(p_stripe_refund_id),
    btrim(p_stripe_payment_intent_id),
    p_amount_usd,
    p_currency,
    null,
    'manual_reconcile',
    btrim(p_actor)
  );
end;
$$;

revoke all on function public.reconcile_existing_topup_refund(uuid, text, text, numeric, text, text)
  from public, anon, authenticated;
grant execute on function public.reconcile_existing_topup_refund(uuid, text, text, numeric, text, text)
  to service_role;

-- Delayed payment confirmation must not overwrite an already-refunded order or
-- clear refunded_amount_usd. After a successful unpaid→paid transition, drain
-- any refund webhooks that arrived early.
create or replace function public.confirm_topup_payment(
  p_order_id uuid,
  p_user_id uuid,
  p_session_id text,
  p_payment_intent_id text,
  p_amount_cents integer,
  p_currency text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_currency text := lower(btrim(coalesce(p_currency, '')));
  v_same_intent boolean;
  v_same_session boolean;
  v_drain jsonb;
  v_lock_pi text;
begin
  -- Serialize with apply_or_queue before mutating payment state / draining.
  select coalesce(nullif(btrim(p_payment_intent_id), ''), stripe_payment_intent_id)
  into v_lock_pi
  from public.topup_orders
  where id = p_order_id;

  if v_lock_pi is not null then
    perform public.lock_topup_refund_payment_intent(v_lock_pi);
  elsif p_payment_intent_id is not null then
    perform public.lock_topup_refund_payment_intent(p_payment_intent_id);
  end if;

  select *
  into v_order
  from public.topup_orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_order.user_id is distinct from p_user_id then
    return jsonb_build_object(
      'result', 'order_mismatch',
      'payment_status', v_order.payment_status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference
    );
  end if;

  v_same_intent := v_order.stripe_payment_intent_id is not null
    and v_order.stripe_payment_intent_id = p_payment_intent_id;
  v_same_session := v_order.stripe_checkout_session_id is not null
    and v_order.stripe_checkout_session_id = p_session_id;

  if v_order.payment_status = 'refunded' or coalesce(v_order.refunded_amount_usd, 0) > 0 then
    return jsonb_build_object(
      'result', 'already_processed',
      'payment_status', v_order.payment_status,
      'status', v_order.status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference,
      'paid_at', v_order.paid_at,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0)
    );
  end if;

  if v_order.payment_status = 'paid' then
    return jsonb_build_object(
      'result', case
        when v_same_intent or v_same_session then 'already_processed'
        else 'intent_mismatch'
      end,
      'payment_status', v_order.payment_status,
      'status', v_order.status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference,
      'paid_at', v_order.paid_at
    );
  end if;

  if p_payment_intent_id is not null
     and v_order.stripe_payment_intent_id is not null
     and v_order.stripe_payment_intent_id is distinct from p_payment_intent_id then
    return jsonb_build_object(
      'result', 'intent_mismatch',
      'payment_status', v_order.payment_status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference
    );
  end if;

  if p_session_id is not null
     and v_order.stripe_checkout_session_id is distinct from p_session_id then
    return jsonb_build_object(
      'result', 'session_mismatch',
      'payment_status', v_order.payment_status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference
    );
  end if;

  if p_session_id is null and v_order.stripe_payment_intent_id is null then
    return jsonb_build_object('result', 'intent_unbound');
  end if;

  if p_session_id is null and v_order.stripe_payment_intent_id is distinct from p_payment_intent_id then
    return jsonb_build_object(
      'result', 'intent_mismatch',
      'payment_status', v_order.payment_status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference
    );
  end if;

  if v_currency <> 'usd' then
    return jsonb_build_object(
      'result', 'currency_mismatch',
      'payment_status', v_order.payment_status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference
    );
  end if;

  if p_amount_cents is null or (v_order.total_usd * 100) <> p_amount_cents::numeric then
    return jsonb_build_object(
      'result', 'amount_mismatch',
      'payment_status', v_order.payment_status,
      'supplier_status', v_order.supplier_status,
      'supplier_reference', v_order.supplier_reference
    );
  end if;

  update public.topup_orders
  set
    payment_status = 'paid',
    status = 'paid',
    paid_at = now(),
    payment_provider = 'stripe',
    stripe_payment_intent_id = coalesce(p_payment_intent_id, stripe_payment_intent_id)
  where id = p_order_id
    and user_id = p_user_id
    and payment_status in ('unpaid', 'pending')
    and coalesce(refunded_amount_usd, 0) = 0
    and (total_usd * 100) = p_amount_cents::numeric
    and (
      (p_session_id is null and stripe_payment_intent_id = p_payment_intent_id)
      or (
        p_session_id is not null
        and stripe_checkout_session_id = p_session_id
        and (
          stripe_payment_intent_id is null
          or p_payment_intent_id is null
          or stripe_payment_intent_id = p_payment_intent_id
        )
      )
    )
  returning * into v_order;

  if not found then
    return jsonb_build_object('result', 'intent_unbound');
  end if;

  v_drain := public.drain_pending_topup_stripe_refunds(p_order_id);
  select * into v_order from public.topup_orders where id = p_order_id;

  return jsonb_build_object(
    'result', 'paid',
    'payment_status', v_order.payment_status,
    'status', v_order.status,
    'supplier_status', v_order.supplier_status,
    'supplier_reference', v_order.supplier_reference,
    'paid_at', v_order.paid_at,
    'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
    'pending_refunds', v_drain
  );
end;
$$;

revoke all on function public.confirm_topup_payment(uuid, uuid, text, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.confirm_topup_payment(uuid, uuid, text, text, integer, text)
  to service_role;
