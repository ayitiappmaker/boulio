-- Checkout replacement must be authorized by Stripe, not by the local expiry clock.
-- Stripe retains idempotency results for 24 hours. The same key is retried only
-- while the attempt is less than 23 hours old.

alter table public.topup_orders
  add column if not exists checkout_attempt_started_at timestamptz;

comment on column public.topup_orders.checkout_attempt_started_at is
  'When the current server-generated checkout attempt began. Used to bound idempotency retries.';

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
      'session_id', v_order.stripe_checkout_session_id
    );
  end if;

  if v_order.status not in ('pending_payment', 'draft')
     or v_order.payment_status not in ('unpaid', 'pending') then
    return jsonb_build_object('result', 'not_payable', 'order_id', v_order.id);
  end if;

  if v_order.stripe_checkout_session_id is not null then
    if v_order.checkout_claim_status = 'open'
       and v_order.stripe_checkout_session_expires_at is not null
       and v_order.stripe_checkout_session_expires_at > now() then
      return jsonb_build_object(
        'result', 'reuse',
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

    return jsonb_build_object(
      'result', 'reconcile',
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
    stripe_checkout_session_expires_at = null
  where id = v_order.id
    and payment_status in ('unpaid', 'pending')
    and status in ('pending_payment', 'draft')
    and stripe_checkout_session_id is null;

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

create or replace function public.begin_topup_checkout_replacement(
  p_order_id uuid,
  p_user_id uuid,
  p_expected_attempt integer,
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
      'session_id', v_order.stripe_checkout_session_id
    );
  end if;

  if v_order.checkout_attempt is distinct from p_expected_attempt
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
    stripe_checkout_session_expires_at = null
  where id = v_order.id
    and user_id = p_user_id
    and payment_status in ('unpaid', 'pending')
    and status in ('pending_payment', 'draft')
    and checkout_attempt = p_expected_attempt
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

revoke all on function public.begin_topup_checkout_replacement(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.begin_topup_checkout_replacement(uuid, uuid, integer, text) to service_role;
