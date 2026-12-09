-- Isolated sandbox mapping for one Natcom airtime product.
-- This is not a migration. It refuses every database except boulio_sandbox.
-- Do not run it against production.

do $$
begin
  if current_database() <> 'boulio_sandbox' then
    raise exception 'Refusing to map products outside the isolated boulio_sandbox database (current: %)', current_database();
  end if;
end $$;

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
    'wholesale_price_usd', 4.63,
    'wholesale_fee_usd', 0,
    'dtone_retail_price_usd', 5.15,
    'required_credit_party_identifier', 'mobile_number',
    'availability_zone', 'INTERNATIONAL'
  )
where carrier = 'Natcom'
  and product_type = 'airtime'
  and name = 'Natcom Airtime $5'
  and amount_usd = 5.00
  and service_fee_usd = 0.99
  and active = true;

do $$
declare
  mapped_count integer;
  price_count integer;
begin
  select count(*) into mapped_count
  from public.topup_products
  where external_provider is not null
     or external_product_id is not null;

  if mapped_count <> 1 then
    raise exception 'Expected exactly one mapped product, found %', mapped_count;
  end if;

  select count(*) into price_count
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
    and external_product_metadata->>'wholesale_price_usd' = '4.63';

  if price_count <> 1 then
    raise exception 'Natcom Airtime $5 mapping or customer price did not match the verified sandbox product';
  end if;
end $$;
