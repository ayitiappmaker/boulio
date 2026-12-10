-- Leave only the verified Natcom Airtime $5 product active.
-- This is not a migration. It refuses every database except boulio_sandbox.
-- Run it after natcom-airtime-5-apply.sql.

\set ON_ERROR_STOP on

begin;

do $$
declare
  active_count integer;
  ready_count integer;
begin
  if current_database() <> 'boulio_sandbox' then
    raise exception 'Refusing to change the catalog outside boulio_sandbox (current: %)', current_database();
  end if;

  update public.topup_products
  set active = false
  where not (
    carrier = 'Natcom'
    and product_type = 'airtime'
    and name = 'Natcom Airtime $5'
    and amount_usd = 5.00
    and service_fee_usd = 0.99
    and external_provider = 'dtone'
    and external_product_id = '9762'
  );

  select count(*) into active_count
  from public.topup_products
  where active = true;

  if active_count <> 1 then
    raise exception 'Expected exactly one active sandbox product, found %', active_count;
  end if;

  select count(*) into ready_count
  from public.topup_products
  where active = true
    and name = 'Natcom Airtime $5'
    and total_usd = 5.99
    and external_product_id = '9762'
    and external_product_metadata->>'recipient_receives' = '647.21 HTG';

  if ready_count <> 1 then
    raise exception 'The only active sandbox product is not the verified Natcom Airtime $5 mapping';
  end if;
end $$;

commit;
