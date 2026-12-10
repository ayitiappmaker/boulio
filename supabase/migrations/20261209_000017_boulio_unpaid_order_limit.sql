-- The unpaid-order cap must hold for every client insert, not only create_topup_order.
-- An interrupted Stripe attempt stays unresolved until its claim is idle.
-- A missing PaymentIntent id is not enough to call that attempt abandoned.
-- Starting a new payment on an order that no longer counts still consumes a slot.

create or replace function public.topup_order_counts_toward_unpaid_limit(p_order public.topup_orders)
returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  v_hours integer := coalesce(public.service_limit('abandoned_unpaid_topup_order_hours'), 24);
begin
  if p_order.user_id is null
     or p_order.status not in ('draft', 'pending_payment')
     or p_order.payment_status not in ('unpaid', 'pending') then
    return false;
  end if;

  if p_order.payment_status = 'unpaid'
     and p_order.stripe_payment_intent_id is null
     and p_order.checkout_claim_status = 'idle'
     and (
       p_order.stripe_checkout_session_id is null
       or p_order.stripe_checkout_session_expires_at is null
       or p_order.stripe_checkout_session_expires_at <= now()
     )
     and p_order.created_at < now() - make_interval(hours => v_hours) then
    return false;
  end if;

  return true;
end;
$$;

create or replace function public.topup_unresolved_unpaid_count(p_user_id uuid)
returns integer
language plpgsql
volatile
set search_path = public
as $$
declare
  v_open integer;
begin
  select count(*)
  into v_open
  from public.topup_orders as candidate
  where candidate.user_id = p_user_id
    and public.topup_order_counts_toward_unpaid_limit(candidate);

  return coalesce(v_open, 0);
end;
$$;

create or replace function public.assert_topup_unpaid_capacity(p_user_id uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_limit integer := coalesce(public.service_limit('max_unresolved_unpaid_topup_orders'), 3);
begin
  perform pg_advisory_xact_lock(hashtext('boulio-unpaid-topup:' || p_user_id::text));

  if public.topup_unresolved_unpaid_count(p_user_id) >= v_limit then
    raise exception 'UNPAID_ORDER_LIMIT';
  end if;
end;
$$;

create or replace function public.topup_new_payment_attempt_allowed(p_order public.topup_orders)
returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_limit integer := coalesce(public.service_limit('max_unresolved_unpaid_topup_orders'), 3);
begin
  if p_order.user_id is null then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtext('boulio-unpaid-topup:' || p_order.user_id::text));

  if public.topup_order_counts_toward_unpaid_limit(p_order) then
    return true;
  end if;

  return public.topup_unresolved_unpaid_count(p_order.user_id) < v_limit;
end;
$$;

revoke all on function public.topup_order_counts_toward_unpaid_limit(public.topup_orders) from public, anon;
revoke all on function public.topup_unresolved_unpaid_count(uuid) from public, anon;
revoke all on function public.assert_topup_unpaid_capacity(uuid) from public, anon;
revoke all on function public.topup_new_payment_attempt_allowed(public.topup_orders) from public, anon;
grant execute on function public.topup_order_counts_toward_unpaid_limit(public.topup_orders) to authenticated, service_role;
grant execute on function public.topup_unresolved_unpaid_count(uuid) to authenticated, service_role;
grant execute on function public.assert_topup_unpaid_capacity(uuid) to authenticated, service_role;
grant execute on function public.topup_new_payment_attempt_allowed(public.topup_orders) to authenticated, service_role;

create or replace function public.protect_topup_order_inserts()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_product public.topup_products%rowtype;
begin
  if auth.role() = 'authenticated' then
    new.user_id := auth.uid();
    new.sender_phone_verified_at := null;
    new.sender_phone := public.normalize_sender_phone(new.sender_phone);
    if new.sender_phone is null then
      raise exception 'SENDER_PHONE_INVALID';
    end if;
    new.sender_email := public.normalize_sender_email(new.sender_email);

    if new.product_id is null then
      raise exception 'A top-up product selection is required to create an order.';
    end if;

    select * into v_product
    from public.topup_products
    where id = new.product_id
      and active = true;

    if not found then
      raise exception 'Selected product is not available.';
    end if;

    new.carrier := v_product.carrier;
    new.product_type := v_product.product_type;
    new.product_name := v_product.name;
    new.amount_usd := v_product.amount_usd;
    new.service_fee_usd := v_product.service_fee_usd;
    new.total_usd := v_product.amount_usd + v_product.service_fee_usd;
    new.status := 'pending_payment';
    new.payment_status := 'unpaid';
    new.supplier_status := 'not_sent';
    new.supplier_reference := null;
    new.paid_at := null;
    new.created_at := now();
    new.checkout_claim_status := 'idle';
    new.checkout_attempt := 0;
    new.stripe_checkout_idempotency_key := null;
    new.checkout_attempt_started_at := null;
    new.stripe_payment_intent_id := null;
    new.stripe_checkout_session_id := null;
    new.stripe_checkout_session_url := null;
    new.stripe_checkout_session_expires_at := null;

    perform public.assert_topup_unpaid_capacity(new.user_id);
  end if;

  return new;
end;
$$;

create or replace function public.protect_topup_order_updates()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.role() = 'authenticated'
    and (
      new.user_id is distinct from old.user_id
      or new.amount_usd is distinct from old.amount_usd
      or new.service_fee_usd is distinct from old.service_fee_usd
      or new.total_usd is distinct from old.total_usd
      or new.status is distinct from old.status
      or new.payment_status is distinct from old.payment_status
      or new.supplier_status is distinct from old.supplier_status
      or new.supplier_reference is distinct from old.supplier_reference
      or new.paid_at is distinct from old.paid_at
      or new.created_at is distinct from old.created_at
      or new.stripe_payment_intent_id is distinct from old.stripe_payment_intent_id
      or new.stripe_checkout_session_id is distinct from old.stripe_checkout_session_id
      or new.stripe_checkout_session_url is distinct from old.stripe_checkout_session_url
      or new.stripe_checkout_session_expires_at is distinct from old.stripe_checkout_session_expires_at
      or new.stripe_checkout_idempotency_key is distinct from old.stripe_checkout_idempotency_key
      or new.checkout_claim_status is distinct from old.checkout_claim_status
      or new.checkout_attempt is distinct from old.checkout_attempt
      or new.checkout_attempt_started_at is distinct from old.checkout_attempt_started_at
      or new.sender_phone_verified_at is distinct from old.sender_phone_verified_at
    ) then
    raise exception 'topup order protected fields cannot be updated directly';
  end if;

  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.protect_topup_payment_attempt()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.checkout_claim_status = 'creating'
     and new.stripe_checkout_idempotency_key is distinct from old.stripe_checkout_idempotency_key
     and not public.topup_new_payment_attempt_allowed(old) then
    raise exception 'UNPAID_ORDER_LIMIT';
  end if;

  return new;
end;
$$;

drop trigger if exists topup_orders_protect_payment_attempt on public.topup_orders;
create trigger topup_orders_protect_payment_attempt
before update on public.topup_orders
for each row
execute function public.protect_topup_payment_attempt();

create or replace function public.create_topup_order(
  p_product_id uuid,
  p_recipient_phone text,
  p_recipient_name text default null,
  p_sender_phone text default null,
  p_sender_email text default null
)
returns public.topup_orders
language plpgsql
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_sender_phone text;
  v_sender_email text;
  v_order public.topup_orders%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required to create a top-up order.';
  end if;

  if trim(coalesce(p_recipient_phone, '')) = '' then
    raise exception 'Recipient phone is required.';
  end if;

  v_sender_phone := public.normalize_sender_phone(p_sender_phone);
  if v_sender_phone is null then
    raise exception 'SENDER_PHONE_INVALID';
  end if;
  v_sender_email := public.normalize_sender_email(p_sender_email);

  perform public.assert_topup_unpaid_capacity(v_user_id);

  insert into public.topup_orders (
    user_id,
    product_id,
    recipient_phone,
    recipient_name,
    sender_phone,
    sender_email,
    sender_phone_verified_at
  ) values (
    v_user_id,
    p_product_id,
    trim(p_recipient_phone),
    coalesce(nullif(trim(p_recipient_name), ''), ''),
    v_sender_phone,
    v_sender_email,
    null
  )
  returning * into v_order;

  return v_order;
end;
$$;
