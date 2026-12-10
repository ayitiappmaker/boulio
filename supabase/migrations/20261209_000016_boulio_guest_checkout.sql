-- Guest airtime checkout contact fields and the unpaid-order cap.
-- Sender phone is unverified contact. It is not a customer key.
-- Anonymous customers remain role authenticated, so existing owner policies stay in place.

alter table public.topup_orders
  add column if not exists sender_phone text,
  add column if not exists sender_email text,
  add column if not exists sender_phone_verified_at timestamptz;

alter table public.topup_orders
  drop constraint if exists topup_orders_sender_phone_e164_check;

alter table public.topup_orders
  add constraint topup_orders_sender_phone_e164_check
  check (sender_phone is null or sender_phone ~ '^\+[1-9][0-9]{7,14}$');

alter table public.topup_orders
  drop constraint if exists topup_orders_sender_email_check;

alter table public.topup_orders
  add constraint topup_orders_sender_email_check
  check (
    sender_email is null
    or (
      char_length(sender_email) <= 254
      and sender_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    )
  );

comment on column public.topup_orders.sender_phone is
  'Unverified E.164 contact for this order. Not unique and not a customer identity.';

comment on column public.topup_orders.sender_phone_verified_at is
  'Empty until a future phone-ownership proof. Clients cannot set it.';

create table if not exists public.service_limits (
  limit_key text primary key,
  limit_value integer not null,
  constraint service_limits_value_check check (limit_value > 0)
);

insert into public.service_limits (limit_key, limit_value)
values
  ('max_unresolved_unpaid_topup_orders', 3),
  ('abandoned_unpaid_topup_order_hours', 24)
on conflict (limit_key) do nothing;

alter table public.service_limits enable row level security;
revoke all on table public.service_limits from public, anon, authenticated;

create or replace function public.service_limit(p_key text)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select limit_value
  from public.service_limits
  where limit_key = p_key
$$;

revoke all on function public.service_limit(text) from public, anon;
grant execute on function public.service_limit(text) to authenticated, service_role;

create or replace function public.normalize_sender_phone(p_phone text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_text text := regexp_replace(coalesce(p_phone, ''), '[^0-9+]', '', 'g');
begin
  if v_text ~ '^[1-9][0-9]{7,14}$' then
    v_text := '+' || v_text;
  end if;

  if v_text ~ '^\+[1-9][0-9]{7,14}$' then
    return v_text;
  end if;

  return null;
end;
$$;

create or replace function public.normalize_sender_email(p_email text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
begin
  if v_email is null then
    return null;
  end if;

  if char_length(v_email) > 254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'SENDER_EMAIL_INVALID';
  end if;

  return v_email;
end;
$$;

revoke all on function public.normalize_sender_phone(text) from public, anon;
revoke all on function public.normalize_sender_email(text) from public, anon;
grant execute on function public.normalize_sender_phone(text) to authenticated, service_role;
grant execute on function public.normalize_sender_email(text) to authenticated, service_role;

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
    new.stripe_payment_intent_id := null;
    new.stripe_checkout_session_id := null;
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
      or new.stripe_payment_intent_id is distinct from old.stripe_payment_intent_id
      or new.stripe_checkout_session_id is distinct from old.stripe_checkout_session_id
      or new.sender_phone_verified_at is distinct from old.sender_phone_verified_at
    ) then
    raise exception 'topup order protected fields cannot be updated directly';
  end if;

  new.updated_at = now();
  return new;
end;
$$;

create or replace function public.reject_anonymous_profile_write()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_anonymous text;
begin
  if to_regprocedure('auth.jwt()') is not null then
    execute 'select auth.jwt() ->> ''is_anonymous''' into v_anonymous;
    if v_anonymous = 'true' then
      raise exception 'PROFILE_NOT_AVAILABLE_FOR_GUEST';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists profiles_reject_anonymous_write on public.profiles;
create trigger profiles_reject_anonymous_write
before insert or update on public.profiles
for each row
execute function public.reject_anonymous_profile_write();

drop function if exists public.create_topup_order(uuid, text, text);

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
  v_limit integer;
  v_abandoned_hours integer;
  v_open integer;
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

  v_limit := coalesce(public.service_limit('max_unresolved_unpaid_topup_orders'), 3);
  v_abandoned_hours := coalesce(public.service_limit('abandoned_unpaid_topup_order_hours'), 24);

  perform pg_advisory_xact_lock(hashtext('boulio-unpaid-topup:' || v_user_id::text));

  select count(*)
  into v_open
  from public.topup_orders
  where user_id = v_user_id
    and status in ('draft', 'pending_payment')
    and payment_status in ('unpaid', 'pending')
    and not (
      payment_status = 'unpaid'
      and stripe_payment_intent_id is null
      and (
        stripe_checkout_session_id is null
        or stripe_checkout_session_expires_at is null
        or stripe_checkout_session_expires_at <= now()
      )
      and created_at < now() - make_interval(hours => v_abandoned_hours)
    );

  if v_open >= v_limit then
    raise exception 'UNPAID_ORDER_LIMIT';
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

revoke all on function public.create_topup_order(uuid, text, text, text, text) from public, anon;
grant execute on function public.create_topup_order(uuid, text, text, text, text) to authenticated;

create or replace function public.topup_business_metrics()
returns table (
  paying_customers bigint,
  first_time_paying_customers bigint,
  returning_paying_customers bigint,
  paid_revenue_usd numeric,
  unverified_phone_contact_estimate bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with paid as (
    select user_id, count(*) as paid_orders, sum(total_usd) as paid_total
    from public.topup_orders
    where payment_status = 'paid'
    group by user_id
  )
  select
    (select count(*) from paid),
    (select count(*) from paid where paid_orders = 1),
    (select count(*) from paid where paid_orders > 1),
    (select coalesce(sum(paid_total), 0) from paid),
    (
      select count(distinct sender_phone)
      from public.topup_orders
      where payment_status = 'paid'
        and sender_phone is not null
        and sender_phone_verified_at is null
    );
$$;

comment on function public.topup_business_metrics() is
  'Service-role payment counts. Unverified phone contacts are an estimate, not customer identities. Guest and registered customers stay distinguished by auth.users.is_anonymous.';

revoke all on function public.topup_business_metrics() from public, anon, authenticated;
grant execute on function public.topup_business_metrics() to service_role;
