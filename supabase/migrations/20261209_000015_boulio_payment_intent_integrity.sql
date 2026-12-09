-- One top-up order has one payable Stripe object.
-- Native payments use a PaymentIntent. An existing hosted Checkout session
-- blocks a new PaymentIntent until Stripe says that session cannot be paid.
-- These functions do not call Stripe, do not store client secrets, and do not
-- start supplier fulfillment.

create unique index if not exists topup_orders_stripe_payment_intent_id_uidx
  on public.topup_orders (stripe_payment_intent_id)
  where stripe_payment_intent_id is not null;

comment on column public.topup_orders.stripe_checkout_idempotency_key is
  'Server-generated Stripe idempotency key for the current top-up payment attempt.';

comment on column public.topup_orders.checkout_claim_status is
  'idle, creating, or open. Creating means a payment attempt is in progress.';

create or replace function public.claim_topup_checkout(
  p_order_id uuid,
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_attempt integer;
  v_key text;
begin
  select *
  into v_order
  from public.topup_orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_order.user_id is distinct from p_user_id then
    return jsonb_build_object('result', 'forbidden');
  end if;

  if v_order.payment_status = 'paid' or v_order.status in ('paid', 'completed') then
    return jsonb_build_object(
      'result', 'paid',
      'order_id', v_order.id,
      'session_id', v_order.stripe_checkout_session_id,
      'payment_intent_id', v_order.stripe_payment_intent_id
    );
  end if;

  if v_order.status not in ('pending_payment', 'draft')
     or v_order.payment_status not in ('unpaid', 'pending') then
    return jsonb_build_object('result', 'not_payable', 'order_id', v_order.id);
  end if;

  if v_order.stripe_payment_intent_id is not null then
    return jsonb_build_object(
      'result', 'reconcile_intent',
      'order_id', v_order.id,
      'total_usd', v_order.total_usd,
      'product_name', v_order.product_name,
      'idempotency_key', v_order.stripe_checkout_idempotency_key,
      'session_id', v_order.stripe_checkout_session_id,
      'payment_intent_id', v_order.stripe_payment_intent_id,
      'checkout_attempt', v_order.checkout_attempt,
      'attempt_started_at', v_order.checkout_attempt_started_at
    );
  end if;

  if v_order.stripe_checkout_session_id is not null then
    return jsonb_build_object(
      'result', 'reconcile_checkout',
      'order_id', v_order.id,
      'total_usd', v_order.total_usd,
      'product_name', v_order.product_name,
      'idempotency_key', v_order.stripe_checkout_idempotency_key,
      'session_id', v_order.stripe_checkout_session_id,
      'session_url', v_order.stripe_checkout_session_url,
      'session_expires_at', v_order.stripe_checkout_session_expires_at,
      'checkout_attempt', v_order.checkout_attempt,
      'attempt_started_at', v_order.checkout_attempt_started_at
    );
  end if;

  if v_order.checkout_claim_status = 'creating'
     and v_order.stripe_checkout_idempotency_key is not null then
    if v_order.checkout_attempt_started_at is not null
       and v_order.checkout_attempt_started_at > now() - interval '23 hours' then
      return jsonb_build_object(
        'result', 'resume',
        'order_id', v_order.id,
        'total_usd', v_order.total_usd,
        'product_name', v_order.product_name,
        'idempotency_key', v_order.stripe_checkout_idempotency_key,
        'checkout_attempt', v_order.checkout_attempt,
        'attempt_started_at', v_order.checkout_attempt_started_at
      );
    end if;

    return jsonb_build_object(
      'result', 'reconcile_attempt',
      'order_id', v_order.id,
      'total_usd', v_order.total_usd,
      'product_name', v_order.product_name,
      'idempotency_key', v_order.stripe_checkout_idempotency_key,
      'checkout_attempt', v_order.checkout_attempt,
      'attempt_started_at', v_order.checkout_attempt_started_at
    );
  end if;

  v_attempt := v_order.checkout_attempt + 1;
  v_key := 'boulio_topup_' || replace(v_order.id::text, '-', '') || '_' || v_attempt::text;

  update public.topup_orders
  set
    checkout_attempt = v_attempt,
    stripe_checkout_idempotency_key = v_key,
    checkout_attempt_started_at = now(),
    checkout_claim_status = 'creating',
    stripe_checkout_session_id = null,
    stripe_checkout_session_url = null,
    stripe_checkout_session_expires_at = null,
    stripe_payment_intent_id = null
  where id = v_order.id
    and payment_status in ('unpaid', 'pending')
    and status in ('pending_payment', 'draft')
    and stripe_checkout_session_id is null
    and stripe_payment_intent_id is null;

  return jsonb_build_object(
    'result', 'create',
    'order_id', v_order.id,
    'total_usd', v_order.total_usd,
    'product_name', v_order.product_name,
    'idempotency_key', v_key,
    'checkout_attempt', v_attempt
  );
end;
$$;

create or replace function public.save_topup_payment_intent(
  p_order_id uuid,
  p_user_id uuid,
  p_idempotency_key text,
  p_payment_intent_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
begin
  if p_idempotency_key is null or p_payment_intent_id is null or btrim(p_payment_intent_id) = '' then
    return jsonb_build_object('result', 'invalid');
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
    return jsonb_build_object('result', 'forbidden');
  end if;

  if v_order.payment_status = 'paid' then
    return jsonb_build_object('result', 'paid', 'payment_intent_id', v_order.stripe_payment_intent_id);
  end if;

  if v_order.stripe_checkout_session_id is not null
     or v_order.stripe_checkout_idempotency_key is distinct from p_idempotency_key
     or (
       v_order.stripe_payment_intent_id is not null
       and v_order.stripe_payment_intent_id is distinct from p_payment_intent_id
     ) then
    return jsonb_build_object(
      'result', 'conflict',
      'payment_intent_id', v_order.stripe_payment_intent_id,
      'session_id', v_order.stripe_checkout_session_id
    );
  end if;

  update public.topup_orders
  set
    stripe_payment_intent_id = p_payment_intent_id,
    checkout_claim_status = 'open',
    payment_provider = 'stripe'
  where id = p_order_id
    and user_id = p_user_id
    and payment_status in ('unpaid', 'pending')
    and status in ('pending_payment', 'draft')
    and stripe_checkout_idempotency_key = p_idempotency_key
    and stripe_checkout_session_id is null
    and (
      stripe_payment_intent_id is null
      or stripe_payment_intent_id = p_payment_intent_id
    )
  returning * into v_order;

  if not found then
    return jsonb_build_object('result', 'conflict');
  end if;

  return jsonb_build_object(
    'result', 'saved',
    'payment_intent_id', v_order.stripe_payment_intent_id
  );
end;
$$;

create or replace function public.save_topup_checkout_session(
  p_order_id uuid,
  p_user_id uuid,
  p_idempotency_key text,
  p_session_id text,
  p_session_url text,
  p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
begin
  if p_idempotency_key is null
     or p_session_id is null
     or p_session_url is null
     or p_expires_at is null then
    return jsonb_build_object('result', 'invalid');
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
    return jsonb_build_object('result', 'forbidden');
  end if;

  if v_order.payment_status = 'paid' then
    return jsonb_build_object('result', 'paid', 'session_id', v_order.stripe_checkout_session_id);
  end if;

  if v_order.stripe_payment_intent_id is not null then
    return jsonb_build_object(
      'result', 'conflict',
      'payment_intent_id', v_order.stripe_payment_intent_id,
      'session_id', v_order.stripe_checkout_session_id
    );
  end if;

  if v_order.stripe_checkout_idempotency_key is distinct from p_idempotency_key
     or (
       v_order.stripe_checkout_session_id is not null
       and v_order.stripe_checkout_session_id is distinct from p_session_id
     ) then
    return jsonb_build_object(
      'result', 'conflict',
      'session_id', v_order.stripe_checkout_session_id
    );
  end if;

  update public.topup_orders
  set
    stripe_checkout_session_id = p_session_id,
    stripe_checkout_session_url = p_session_url,
    stripe_checkout_session_expires_at = p_expires_at,
    checkout_claim_status = 'open',
    payment_provider = 'stripe'
  where id = p_order_id
    and user_id = p_user_id
    and payment_status in ('unpaid', 'pending')
    and status in ('pending_payment', 'draft')
    and stripe_payment_intent_id is null
    and stripe_checkout_idempotency_key = p_idempotency_key
    and (
      stripe_checkout_session_id is null
      or stripe_checkout_session_id = p_session_id
    )
  returning * into v_order;

  if not found then
    return jsonb_build_object('result', 'conflict');
  end if;

  return jsonb_build_object(
    'result', 'saved',
    'session_id', v_order.stripe_checkout_session_id,
    'session_url', v_order.stripe_checkout_session_url
  );
end;
$$;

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
begin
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

  return jsonb_build_object(
    'result', 'paid',
    'payment_status', v_order.payment_status,
    'status', v_order.status,
    'supplier_status', v_order.supplier_status,
    'supplier_reference', v_order.supplier_reference,
    'paid_at', v_order.paid_at
  );
end;
$$;

drop function if exists public.begin_topup_checkout_replacement(uuid, uuid, integer, text);

create or replace function public.begin_topup_payment_replacement(
  p_order_id uuid,
  p_user_id uuid,
  p_expected_attempt integer,
  p_expected_payment_intent_id text,
  p_expected_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.topup_orders%rowtype;
  v_attempt integer;
  v_key text;
begin
  select *
  into v_order
  from public.topup_orders
  where id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_order.user_id is distinct from p_user_id then
    return jsonb_build_object('result', 'forbidden');
  end if;

  if v_order.payment_status = 'paid' or v_order.status in ('paid', 'completed') then
    return jsonb_build_object(
      'result', 'paid',
      'order_id', v_order.id,
      'payment_intent_id', v_order.stripe_payment_intent_id,
      'session_id', v_order.stripe_checkout_session_id
    );
  end if;

  if v_order.checkout_attempt is distinct from p_expected_attempt
     or v_order.stripe_payment_intent_id is distinct from p_expected_payment_intent_id
     or v_order.stripe_checkout_session_id is distinct from p_expected_session_id then
    return jsonb_build_object('result', 'retry');
  end if;

  v_attempt := v_order.checkout_attempt + 1;
  v_key := 'boulio_topup_' || replace(v_order.id::text, '-', '') || '_' || v_attempt::text;

  update public.topup_orders
  set
    checkout_attempt = v_attempt,
    stripe_checkout_idempotency_key = v_key,
    checkout_attempt_started_at = now(),
    checkout_claim_status = 'creating',
    stripe_checkout_session_id = null,
    stripe_checkout_session_url = null,
    stripe_checkout_session_expires_at = null,
    stripe_payment_intent_id = null
  where id = v_order.id
    and user_id = p_user_id
    and payment_status in ('unpaid', 'pending')
    and status in ('pending_payment', 'draft')
    and checkout_attempt = p_expected_attempt
    and stripe_payment_intent_id is not distinct from p_expected_payment_intent_id
    and stripe_checkout_session_id is not distinct from p_expected_session_id;

  if not found then
    return jsonb_build_object('result', 'retry');
  end if;

  return jsonb_build_object(
    'result', 'create',
    'order_id', v_order.id,
    'total_usd', v_order.total_usd,
    'product_name', v_order.product_name,
    'idempotency_key', v_key,
    'checkout_attempt', v_attempt
  );
end;
$$;

revoke all on function public.save_topup_payment_intent(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.begin_topup_payment_replacement(uuid, uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.save_topup_payment_intent(uuid, uuid, text, text) to service_role;
grant execute on function public.begin_topup_payment_replacement(uuid, uuid, integer, text, text) to service_role;
