-- Phase 02H.10A: durable automatic fulfillment intents.
--
-- After the first verified confirm_topup_payment transition to paid, insert one
-- intent row per order. A background worker (outside the Stripe webhook request)
-- claims and processes intents when BOULIO_AUTO_FULFILLMENT=enabled and the
-- order is beta-authorized. Supplier submission still uses claim_topup_fulfillment.

create table if not exists public.topup_fulfillment_intents (
  order_id uuid primary key references public.topup_orders (id) on delete cascade,
  status text not null
    check (status in ('pending', 'processing', 'completed', 'failed', 'cancelled', 'needs_review')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  response_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  claimed_at timestamptz,
  completed_at timestamptz
);

create index if not exists topup_fulfillment_intents_pending_idx
  on public.topup_fulfillment_intents (created_at asc, order_id asc)
  where status in ('pending', 'processing');

alter table public.topup_fulfillment_intents enable row level security;
revoke all on table public.topup_fulfillment_intents from public, anon, authenticated;
grant all on table public.topup_fulfillment_intents to service_role;

-- Idempotent enqueue: one intent per order. Never creates a second job.
create or replace function public.enqueue_topup_fulfillment_intent(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_existing public.topup_fulfillment_intents%rowtype;
begin
  select * into v_order
  from public.topup_orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_order.payment_status = 'refunded' or coalesce(v_order.refunded_amount_usd, 0) > 0 then
    return jsonb_build_object(
      'result', 'blocked_refund',
      'payment_status', v_order.payment_status,
      'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0)
    );
  end if;

  if v_order.payment_status is distinct from 'paid' then
    return jsonb_build_object(
      'result', 'not_paid',
      'payment_status', v_order.payment_status
    );
  end if;

  select * into v_existing
  from public.topup_fulfillment_intents
  where order_id = p_order_id;

  if found then
    return jsonb_build_object(
      'result', 'already_enqueued',
      'status', v_existing.status,
      'order_id', v_existing.order_id
    );
  end if;

  insert into public.topup_fulfillment_intents (order_id, status)
  values (p_order_id, 'pending')
  on conflict (order_id) do nothing
  returning * into v_existing;

  if not found then
    select * into v_existing
    from public.topup_fulfillment_intents
    where order_id = p_order_id;
    return jsonb_build_object(
      'result', 'already_enqueued',
      'status', v_existing.status,
      'order_id', v_existing.order_id
    );
  end if;

  return jsonb_build_object(
    'result', 'enqueued',
    'status', v_existing.status,
    'order_id', v_existing.order_id
  );
end;
$$;

revoke all on function public.enqueue_topup_fulfillment_intent(uuid)
  from public, anon, authenticated;
grant execute on function public.enqueue_topup_fulfillment_intent(uuid)
  to service_role;

-- Claim one due intent for the worker. Reclaims stale processing rows after timeout.
create or replace function public.claim_topup_fulfillment_intent(
  p_stale_after_seconds integer default 300
)
returns table (
  order_id uuid,
  status text,
  attempts integer,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id uuid;
  v_stale interval := make_interval(secs => greatest(coalesce(p_stale_after_seconds, 300), 30));
begin
  select i.order_id
  into v_order_id
  from public.topup_fulfillment_intents i
  where i.status = 'pending'
     or (
       i.status = 'processing'
       and i.claimed_at is not null
       and i.claimed_at < now() - v_stale
     )
  order by i.created_at asc, i.order_id asc
  for update skip locked
  limit 1;

  if v_order_id is null then
    return;
  end if;

  return query
  update public.topup_fulfillment_intents i
  set
    status = 'processing',
    attempts = i.attempts + 1,
    claimed_at = now(),
    updated_at = now(),
    last_error = null
  where i.order_id = v_order_id
  returning i.order_id, i.status, i.attempts, i.created_at;
end;
$$;

revoke all on function public.claim_topup_fulfillment_intent(integer)
  from public, anon, authenticated;
grant execute on function public.claim_topup_fulfillment_intent(integer)
  to service_role;

-- Claim one specific due intent (used after beta allowlist filtering).
create or replace function public.claim_topup_fulfillment_intent_for_order(
  p_order_id uuid,
  p_stale_after_seconds integer default 300
)
returns table (
  order_id uuid,
  status text,
  attempts integer,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stale interval := make_interval(secs => greatest(coalesce(p_stale_after_seconds, 300), 30));
  v_found uuid;
begin
  select i.order_id
  into v_found
  from public.topup_fulfillment_intents i
  where i.order_id = p_order_id
    and (
      i.status = 'pending'
      or (
        i.status = 'processing'
        and i.claimed_at is not null
        and i.claimed_at < now() - v_stale
      )
    )
  for update skip locked;

  if v_found is null then
    return;
  end if;

  return query
  update public.topup_fulfillment_intents i
  set
    status = 'processing',
    attempts = i.attempts + 1,
    claimed_at = now(),
    updated_at = now(),
    last_error = null
  where i.order_id = v_found
  returning i.order_id, i.status, i.attempts, i.created_at;
end;
$$;

revoke all on function public.claim_topup_fulfillment_intent_for_order(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_topup_fulfillment_intent_for_order(uuid, integer)
  to service_role;

-- Completing an intent requires the claim ownership token (attempts) so a
-- stale worker cannot overwrite a newer claim's result.
drop function if exists public.complete_topup_fulfillment_intent(uuid, text, text, text);

create or replace function public.complete_topup_fulfillment_intent(
  p_order_id uuid,
  p_claim_attempts integer,
  p_status text,
  p_response_code text default null,
  p_last_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  if p_claim_attempts is null or p_claim_attempts < 1 then
    return jsonb_build_object('result', 'invalid_claim_token');
  end if;

  if p_status not in ('completed', 'failed', 'cancelled', 'needs_review', 'pending') then
    raise exception 'invalid fulfillment intent status: %', p_status;
  end if;

  update public.topup_fulfillment_intents
  set
    status = p_status,
    response_code = p_response_code,
    last_error = p_last_error,
    updated_at = now(),
    completed_at = case
      when p_status in ('completed', 'failed', 'cancelled', 'needs_review') then now()
      else null
    end,
    claimed_at = case when p_status = 'pending' then null else claimed_at end
  where order_id = p_order_id
    and status = 'processing'
    and attempts = p_claim_attempts;

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    return jsonb_build_object(
      'result', 'claim_mismatch',
      'order_id', p_order_id,
      'claim_attempts', p_claim_attempts
    );
  end if;

  return jsonb_build_object(
    'result', 'completed',
    'order_id', p_order_id,
    'status', p_status,
    'claim_attempts', p_claim_attempts
  );
end;
$$;

revoke all on function public.complete_topup_fulfillment_intent(uuid, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.complete_topup_fulfillment_intent(uuid, integer, text, text, text)
  to service_role;

create or replace function public.cancel_topup_fulfillment_intent_for_refund(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.topup_fulfillment_intents
  set
    status = 'cancelled',
    response_code = 'BLOCKED_REFUND',
    last_error = 'Refund recorded before automatic fulfillment.',
    updated_at = now(),
    completed_at = now()
  where order_id = p_order_id
    and status in ('pending', 'processing');

  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.cancel_topup_fulfillment_intent_for_refund(uuid)
  from public, anon, authenticated;
grant execute on function public.cancel_topup_fulfillment_intent_for_refund(uuid)
  to service_role;

-- Re-define confirm_topup_payment so the first paid transition also enqueues
-- a durable intent in the same transaction (after pending-refund drain).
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
  v_intent jsonb;
begin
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

  v_intent := jsonb_build_object('result', 'skipped');
  if v_order.payment_status = 'paid' and coalesce(v_order.refunded_amount_usd, 0) = 0 then
    v_intent := public.enqueue_topup_fulfillment_intent(p_order_id);
  end if;

  return jsonb_build_object(
    'result', 'paid',
    'payment_status', v_order.payment_status,
    'status', v_order.status,
    'supplier_status', v_order.supplier_status,
    'supplier_reference', v_order.supplier_reference,
    'paid_at', v_order.paid_at,
    'refunded_amount_usd', coalesce(v_order.refunded_amount_usd, 0),
    'pending_refunds', v_drain,
    'fulfillment_intent', v_intent
  );
end;
$$;

revoke all on function public.confirm_topup_payment(uuid, uuid, text, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.confirm_topup_payment(uuid, uuid, text, text, integer, text)
  to service_role;
