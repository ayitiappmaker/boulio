-- Restrict public data-request access to one exact, high-entropy request code.
--
-- The original public SELECT policy exposed every open row to anonymous
-- PostgREST queries. The public review flow now uses a SECURITY DEFINER RPC
-- that returns only the fields needed to review and pay one open request.

drop policy if exists "Data requests are publicly readable when open"
  on public.data_requests;

revoke select on table public.data_requests from anon;

create or replace function public.generate_data_request_code()
returns text
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '');
$$;

alter table public.data_requests
  drop constraint if exists data_requests_request_code_entropy_check;

alter table public.data_requests
  add constraint data_requests_request_code_entropy_check
  check (request_code ~ '^[0-9a-f]{32}$') not valid;

alter table public.data_requests
  validate constraint data_requests_request_code_entropy_check;

create or replace function public.get_public_data_request(p_request_code text)
returns table (
  recipient_phone_masked text,
  carrier text,
  product_name text,
  bundle_label text,
  total_usd numeric
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    case
      when pg_catalog.length(
        pg_catalog.regexp_replace(data_request.recipient_phone, '[^0-9]', '', 'g')
      ) >= 4
        then '•••• ' || pg_catalog.right(
          pg_catalog.regexp_replace(data_request.recipient_phone, '[^0-9]', '', 'g'),
          4
        )
      else '••••'
    end as recipient_phone_masked,
    data_request.carrier,
    data_request.product_name,
    data_request.bundle_label,
    data_request.total_usd
  from public.data_requests as data_request
  where p_request_code is not null
    and pg_catalog.lower(pg_catalog.btrim(p_request_code)) ~ '^[0-9a-f]{32}$'
    and data_request.request_code = pg_catalog.lower(pg_catalog.btrim(p_request_code))
    and data_request.public_status = 'open'
    and (
      data_request.expires_at is null
      or data_request.expires_at > pg_catalog.statement_timestamp()
    )
  limit 1;
$$;

comment on function public.get_public_data_request(text) is
  'Returns the minimum public checkout fields for one exact open, unexpired data-request code.';

revoke all on function public.get_public_data_request(text) from public;
grant execute on function public.get_public_data_request(text) to anon, authenticated;
