-- Removes the isolated Natcom Airtime $5 sandbox mapping.
-- This is not a migration. It refuses every database except boulio_sandbox.
-- Execute with psql. ON_ERROR_STOP is required so validation stops the script.
-- The transaction commits only after every check passes.

\set ON_ERROR_STOP on

begin;

do $$
declare
  updated_count integer;
  mapped_count integer;
begin
  if current_database() <> 'boulio_sandbox' then
    raise exception 'Refusing to change products outside the isolated boulio_sandbox database (current: %)', current_database();
  end if;

  update public.topup_products
  set
    external_provider = null,
    external_product_id = null,
    external_product_metadata = null
  where carrier = 'Natcom'
    and product_type = 'airtime'
    and name = 'Natcom Airtime $5'
    and amount_usd = 5.00
    and service_fee_usd = 0.99
    and total_usd = 5.99
    and external_provider = 'dtone'
    and external_product_id = '9762';

  get diagnostics updated_count = row_count;

  if updated_count <> 1 then
    raise exception 'Expected to reverse exactly one Natcom Airtime $5 sandbox mapping, updated %', updated_count;
  end if;

  select count(*) into mapped_count
  from public.topup_products
  where external_provider is not null
     or external_product_id is not null
     or external_product_metadata is not null;

  if mapped_count <> 0 then
    raise exception 'Expected every product to be unmapped after reversal, found %', mapped_count;
  end if;
end $$;

commit;
