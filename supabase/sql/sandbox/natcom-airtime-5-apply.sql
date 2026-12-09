-- Isolated sandbox mapping for one Natcom airtime product.
-- This is not a migration. It refuses every database except boulio_sandbox.
-- Do not run it against production.
-- Execute with psql. ON_ERROR_STOP is required so validation stops the script.
-- The transaction commits only after every check passes.

\set ON_ERROR_STOP on

begin;

do $$
declare
  updated_count integer;
  mapped_count integer;
  ready_count integer;
begin
  if current_database() <> 'boulio_sandbox' then
    raise exception 'Refusing to map products outside the isolated boulio_sandbox database (current: %)', current_database();
  end if;

  update public.topup_products
  set
    external_provider = 'dtone',
    external_product_id = '9762',
    external_product_metadata = jsonb_build_object(
      'provider', 'dtone',
      'dtone_product_id', '9762',
      'operator_id', 1703,
      'operator_name', 'Natcom Haiti',
      'country_iso_code', 'HTI',
      'dtone_product_type', 'FIXED_VALUE_RECHARGE',
      'service_name', 'Mobile',
      'subservice_name', 'Airtime',
      'recipient_receives', '647.21 HTG',
      'benefit_amount', 647.21,
      'benefit_type', 'CREDITS',
      'recipient_currency', 'HTG',
      'promotion_bonus', 0,
      'supplier_destination_amount', 5,
      'supplier_destination_currency', 'USD',
      'required_credit_party_identifier', 'mobile_number',
      'availability_zone', 'INTERNATIONAL'
    )
  where carrier = 'Natcom'
    and product_type = 'airtime'
    and name = 'Natcom Airtime $5'
    and amount_usd = 5.00
    and service_fee_usd = 0.99
    and active = true
    and (
      (
        external_provider is null
        and external_product_id is null
        and external_product_metadata is null
      )
      or (
        external_provider = 'dtone'
        and external_product_id = '9762'
      )
    );

  get diagnostics updated_count = row_count;

  if updated_count <> 1 then
    raise exception 'Refusing to overwrite an unexpected product mapping. Expected to update exactly one unmapped or already-verified Natcom Airtime $5 row, updated %', updated_count;
  end if;

  select count(*) into mapped_count
  from public.topup_products
  where external_provider is not null
     or external_product_id is not null
     or external_product_metadata is not null;

  if mapped_count <> 1 then
    raise exception 'Expected exactly one mapped product, found %', mapped_count;
  end if;

  select count(*) into ready_count
  from public.topup_products
  where name = 'Natcom Airtime $5'
    and carrier = 'Natcom'
    and product_type = 'airtime'
    and amount_usd = 5.00
    and service_fee_usd = 0.99
    and total_usd = 5.99
    and external_provider = 'dtone'
    and external_product_id = '9762'
    and external_product_metadata->>'recipient_receives' = '647.21 HTG'
    and external_product_metadata->>'benefit_amount' = '647.21'
    and external_product_metadata->>'recipient_currency' = 'HTG'
    and external_product_metadata->>'supplier_destination_amount' = '5'
    and external_product_metadata->>'supplier_destination_currency' = 'USD'
    and not (
      external_product_metadata ?| array[
        'wholesale_price_usd',
        'wholesale_fee_usd',
        'dtone_retail_price_usd'
      ]::text[]
    );

  if ready_count <> 1 then
    raise exception 'Natcom Airtime $5 mapping, recipient benefit, or customer price did not match the verified sandbox product';
  end if;
end $$;

commit;
