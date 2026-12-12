-- Refresh Haiti mobile carrier suggestions from CONATEL/ITU number blocks.
-- Detection remains a suggestion. Explicit confirmation is still required when
-- the selected product disagrees with the suggested carrier.
--
-- Sources:
-- - ITU Operational Bulletin No. 1118 (1.II.2017), CONATEL 20.I.2017
-- - ITU Operational Bulletin No. 983 (1.VI.2011), CONATEL 18.V.2011
-- - Google libphonenumber +509 carrier metadata (cross-check for 32/33/35)

create or replace function public.haiti_carrier_from_phone(p_phone text)
returns text
language sql
immutable
set search_path = public
as $$
  with local_digits as (
    select public.haiti_local_mobile_digits(p_phone) as value
  )
  select case
    when value is null then null
    when left(value, 3) in ('490', '491', '492', '493', '494') then 'Digicel'
    when left(value, 3) in ('390', '391', '392', '393', '394', '399') then 'Digicel'
    when left(value, 2) in ('30', '31', '34', '36', '37', '38', '44', '46', '47') then 'Digicel'
    when left(value, 2) in ('32', '33', '35', '40', '41', '42', '43') then 'Natcom'
    else null
  end
  from local_digits;
$$;

comment on function public.haiti_carrier_from_phone(text) is
  'Suggest Digicel/Natcom from CONATEL/ITU mobile blocks. Unlisted blocks return null.';

revoke all on function public.haiti_carrier_from_phone(text) from public, anon;
grant execute on function public.haiti_carrier_from_phone(text) to authenticated, service_role;
