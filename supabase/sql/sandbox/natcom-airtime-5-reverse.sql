-- Removes the isolated Natcom Airtime $5 sandbox mapping.
-- This is not a migration. It refuses every database except boulio_sandbox.

do $$
begin
  if current_database() <> 'boulio_sandbox' then
    raise exception 'Refusing to change products outside the isolated boulio_sandbox database (current: %)', current_database();
  end if;
end $$;

update public.topup_products
set
  external_provider = null,
  external_product_id = null,
  external_product_metadata = null
where carrier = 'Natcom'
  and product_type = 'airtime'
  and name = 'Natcom Airtime $5'
  and external_product_id = '9762';

do $$
declare
  mapped_count integer;
begin
  select count(*) into mapped_count
  from public.topup_products
  where external_provider is not null
     or external_product_id is not null
     or external_product_metadata is not null;

  if mapped_count <> 0 then
    raise exception 'Expected every product to be unmapped after reversal, found %', mapped_count;
  end if;
end $$;
