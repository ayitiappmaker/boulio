-- Reserve an order across Stripe cancellation so checkout cannot race abandonment.
-- The new claim state is required because a SQL row lock cannot span a Stripe request.
alter table public.topup_orders drop constraint if exists topup_orders_checkout_claim_status_check;
alter table public.topup_orders add constraint topup_orders_checkout_claim_status_check
  check (checkout_claim_status in ('idle', 'creating', 'open', 'abandoning', 'abandoned'));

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

  if v_order.checkout_claim_status = 'abandoning' then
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


create or replace function public.claim_topup_abandonment(p_order_id uuid, p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_order public.topup_orders%rowtype;
begin
  select * into v_order from public.topup_orders where id = p_order_id for update;
  if not found then return jsonb_build_object('result', 'not_found'); end if;
  if v_order.user_id is distinct from p_user_id then return jsonb_build_object('result', 'forbidden'); end if;
  if v_order.status = 'cancelled' and v_order.payment_status = 'unpaid'
     and v_order.checkout_claim_status = 'abandoned' then
    return jsonb_build_object('result', 'abandoned');
  end if;
  if v_order.status not in ('draft', 'pending_payment') or v_order.payment_status <> 'unpaid'
     or v_order.supplier_status <> 'not_sent' or v_order.stripe_checkout_session_id is not null then
    return jsonb_build_object('result', 'blocked');
  end if;
  if v_order.checkout_claim_status = 'creating' then
    return jsonb_build_object('result', 'blocked');
  end if;
  if v_order.checkout_claim_status not in ('idle', 'open', 'abandoning') then
    return jsonb_build_object('result', 'blocked');
  end if;
  -- An idle order without an intent is safe. An open order must have its intent checked.
  if v_order.checkout_claim_status = 'open' and v_order.stripe_payment_intent_id is null then
    return jsonb_build_object('result', 'blocked');
  end if;
  update public.topup_orders set checkout_claim_status = 'abandoning'
  where id = v_order.id and checkout_claim_status <> 'abandoning';
  return jsonb_build_object('result', 'claimed', 'order_id', v_order.id,
    'payment_intent_id', v_order.stripe_payment_intent_id,
    'checkout_attempt', v_order.checkout_attempt,
    'total_usd', v_order.total_usd);
end;
$$;

create or replace function public.finish_topup_abandonment(
  p_order_id uuid, p_user_id uuid, p_expected_attempt integer, p_expected_payment_intent_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_order public.topup_orders%rowtype;
begin
  select * into v_order from public.topup_orders where id = p_order_id for update;
  if not found then return jsonb_build_object('result', 'not_found'); end if;
  if v_order.user_id is distinct from p_user_id then return jsonb_build_object('result', 'forbidden'); end if;
  if v_order.status = 'cancelled' and v_order.payment_status = 'unpaid'
     and v_order.checkout_claim_status = 'abandoned' then
    return jsonb_build_object('result', 'abandoned');
  end if;
  if v_order.checkout_claim_status <> 'abandoning'
     or v_order.status not in ('draft', 'pending_payment')
     or v_order.payment_status <> 'unpaid'
     or v_order.supplier_status <> 'not_sent'
     or v_order.stripe_checkout_session_id is not null
     or v_order.checkout_attempt is distinct from p_expected_attempt
     or v_order.stripe_payment_intent_id is distinct from p_expected_payment_intent_id then
    return jsonb_build_object('result', 'blocked');
  end if;
  update public.topup_orders set status = 'cancelled', checkout_claim_status = 'abandoned'
  where id = v_order.id;
  return jsonb_build_object('result', 'abandoned');
end;
$$;

-- Checkout replacement cannot turn an abandonment reservation back into a payable attempt.
create or replace function public.block_abandonment_payment_replacement()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.checkout_claim_status = 'abandoning'
     and new.checkout_claim_status = 'creating' then
    raise exception 'TOPUP_ABANDONMENT_IN_PROGRESS';
  end if;
  return new;
end;
$$;
drop trigger if exists topup_orders_block_abandonment_replacement on public.topup_orders;
create trigger topup_orders_block_abandonment_replacement
before update on public.topup_orders for each row
execute function public.block_abandonment_payment_replacement();

revoke all on function public.claim_topup_abandonment(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_topup_abandonment(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.claim_topup_abandonment(uuid, uuid) to service_role;
grant execute on function public.finish_topup_abandonment(uuid, uuid, integer, text) to service_role;

-- A delayed or inconsistent webhook must not resurrect a canceled order.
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

  if v_order.status = 'cancelled' then
    return jsonb_build_object('result', 'abandoned');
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

