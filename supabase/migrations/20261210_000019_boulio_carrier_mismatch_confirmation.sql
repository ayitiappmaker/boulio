-- Reject a known Haiti prefix that disagrees with the selected product
-- unless this same request explicitly confirms that phone and carrier.
-- Confirmation is transaction-local. It is not stored on the order.
-- Existing rows are not updated.

create or replace function public.haiti_local_mobile_digits(p_phone text)
returns text
language sql
immutable
set search_path = public
as $$
  with digits as (
    select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') as value
  )
  select case
    when length(value) = 8 then value
    when length(value) = 11 and left(value, 3) = '509' then substr(value, 4)
    else null
  end
  from digits;
$$;

create or replace function public.haiti_carrier_from_phone(p_phone text)
returns text
language sql
immutable
set search_path = public
as $$
  select case left(local_digits, 2)
    when '30' then 'Digicel'
    when '31' then 'Digicel'
    when '34' then 'Digicel'
    when '36' then 'Digicel'
    when '37' then 'Digicel'
    when '38' then 'Digicel'
    when '39' then 'Digicel'
    when '40' then 'Natcom'
    when '41' then 'Natcom'
    when '42' then 'Natcom'
    when '43' then 'Natcom'
    when '46' then 'Natcom'
    when '47' then 'Natcom'
    when '48' then 'Natcom'
    when '49' then 'Natcom'
    else null
  end
  from (select public.haiti_local_mobile_digits(p_phone) as local_digits) detected
  where local_digits is not null;
$$;

revoke all on function public.haiti_local_mobile_digits(text) from public, anon;
revoke all on function public.haiti_carrier_from_phone(text) from public, anon;
grant execute on function public.haiti_local_mobile_digits(text) to authenticated, service_role;
grant execute on function public.haiti_carrier_from_phone(text) to authenticated, service_role;

create or replace function public.protect_topup_order_inserts()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_product public.topup_products%rowtype;
  v_detected text;
  v_phone text;
  v_confirmation text;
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

    v_phone := public.haiti_local_mobile_digits(new.recipient_phone);
    v_detected := public.haiti_carrier_from_phone(new.recipient_phone);
    if v_detected is not null and v_detected is distinct from v_product.carrier then
      v_confirmation := current_setting('boulio.carrier_confirmation', true);
      if v_phone is null
         or v_confirmation is distinct from ('509' || v_phone || '|' || v_product.carrier) then
        raise exception 'CARRIER_MISMATCH_UNCONFIRMED';
      end if;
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
    perform set_config('boulio.carrier_confirmation', '', true);
  end if;

  return new;
end;
$$;

drop function if exists public.create_topup_order(uuid, text, text, text, text);

create or replace function public.create_topup_order(
  p_product_id uuid,
  p_recipient_phone text,
  p_recipient_name text default null,
  p_sender_phone text default null,
  p_sender_email text default null,
  p_carrier_confirmed boolean default false
)
returns public.topup_orders
language plpgsql
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_sender_phone text;
  v_sender_email text;
  v_phone text;
  v_carrier text;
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

  v_phone := public.haiti_local_mobile_digits(p_recipient_phone);
  select carrier into v_carrier
  from public.topup_products
  where id = p_product_id
    and active = true;

  if p_carrier_confirmed is true and v_phone is not null and v_carrier is not null then
    perform set_config('boulio.carrier_confirmation', '509' || v_phone || '|' || v_carrier, true);
  else
    perform set_config('boulio.carrier_confirmation', '', true);
  end if;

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

revoke all on function public.create_topup_order(uuid, text, text, text, text, boolean) from public, anon;
grant execute on function public.create_topup_order(uuid, text, text, text, text, boolean) to authenticated;
