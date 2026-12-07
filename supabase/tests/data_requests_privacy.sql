-- Executable regression tests for the public data-request privacy boundary.
-- Run against an isolated database after all project migrations are applied.

\set ON_ERROR_STOP on

begin;

create or replace function pg_temp.assert_true(condition boolean, message text)
returns void
language plpgsql
as $$
begin
  if condition is not true then
    raise exception 'assertion failed: %', message;
  end if;
end;
$$;

insert into auth.users (id)
values
  ('10000000-0000-4000-8000-000000000001'),
  ('20000000-0000-4000-8000-000000000002');

insert into public.data_requests (
  requester_user_id,
  recipient_phone,
  carrier,
  product_name,
  bundle_label,
  amount_usd,
  service_fee_usd,
  request_code,
  public_status,
  internal_status,
  payment_status,
  fulfillment_status,
  expires_at
)
values
  (
    '10000000-0000-4000-8000-000000000001',
    '+509 31 11 12 34',
    'digicel',
    'Owner open package',
    '1 GB',
    5,
    1,
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'open',
    'created',
    'unpaid',
    'not_started',
    now() + interval '1 day'
  ),
  (
    '20000000-0000-4000-8000-000000000002',
    '+509 32 22 56 78',
    'natcom',
    'Unrelated package',
    '2 GB',
    8,
    1,
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'open',
    'created',
    'unpaid',
    'not_started',
    now() + interval '1 day'
  ),
  (
    '10000000-0000-4000-8000-000000000001',
    '+509 33 33 90 12',
    'digicel',
    'Closed package',
    '3 GB',
    10,
    1,
    'cccccccccccccccccccccccccccccccc',
    'completed',
    'completed',
    'paid',
    'successful',
    now() + interval '1 day'
  ),
  (
    '10000000-0000-4000-8000-000000000001',
    '+509 34 44 34 56',
    'natcom',
    'Expired package',
    '4 GB',
    12,
    1,
    'dddddddddddddddddddddddddddddddd',
    'open',
    'created',
    'unpaid',
    'not_started',
    now() - interval '1 minute'
  );

-- Request-code generation remains 128-bit UUID entropy encoded as 32 hex
-- characters, is volatile, and does not repeat across a meaningful sample.
do $$
declare
  generated_count integer;
  distinct_count integer;
  all_valid boolean;
  function_volatility "char";
begin
  select count(*), count(distinct generated.code), bool_and(generated.code ~ '^[0-9a-f]{32}$')
  into generated_count, distinct_count, all_valid
  from (
    select public.generate_data_request_code() as code
    from generate_series(1, 2048)
  ) as generated;

  select provolatile
  into function_volatility
  from pg_proc
  where oid = 'public.generate_data_request_code()'::regprocedure;

  perform pg_temp.assert_true(generated_count = 2048, 'expected generator sample size');
  perform pg_temp.assert_true(distinct_count = 2048, 'request codes must be unique in sample');
  perform pg_temp.assert_true(all_valid, 'request codes must be 32 lowercase hex characters');
  perform pg_temp.assert_true(function_volatility = 'v', 'request-code generator must be VOLATILE');
end;
$$;

-- The table constraint rejects weak or malformed request codes.
do $$
begin
  begin
    insert into public.data_requests (
      recipient_phone,
      carrier,
      product_name,
      amount_usd,
      request_code
    )
    values ('+509 30 00 00 00', 'digicel', 'Invalid code', 1, 'short-code');

    raise exception 'malformed request code was accepted';
  exception
    when check_violation then null;
  end;
end;
$$;

-- The RPC contract is SECURITY DEFINER with an explicit empty search_path,
-- no PUBLIC execute grant, and grants only for the API roles that need it.
do $$
declare
  function_record pg_proc%rowtype;
  public_execute_grants integer;
begin
  select *
  into function_record
  from pg_proc
  where oid = 'public.get_public_data_request(text)'::regprocedure;

  select count(*)
  into public_execute_grants
  from aclexplode(function_record.proacl)
  where grantee = 0
    and privilege_type = 'EXECUTE';

  perform pg_temp.assert_true(function_record.prosecdef, 'lookup RPC must be SECURITY DEFINER');
  perform pg_temp.assert_true(
    function_record.proconfig @> array['search_path=""'],
    'lookup RPC must use an explicit empty search_path'
  );
  perform pg_temp.assert_true(public_execute_grants = 0, 'PUBLIC must not execute lookup RPC');
  perform pg_temp.assert_true(
    has_function_privilege('anon', 'public.get_public_data_request(text)', 'EXECUTE'),
    'anon must execute lookup RPC'
  );
  perform pg_temp.assert_true(
    has_function_privilege('authenticated', 'public.get_public_data_request(text)', 'EXECUTE'),
    'authenticated must execute lookup RPC'
  );
end;
$$;

-- Anonymous table-wide enumeration fails at the privilege boundary.
set local role anon;
do $$
begin
  begin
    perform count(*) from public.data_requests;
    raise exception 'anonymous table enumeration unexpectedly succeeded';
  exception
    when insufficient_privilege then null;
  end;
end;
$$;
reset role;

-- One valid open code returns exactly the five permitted public fields.
set local role anon;
do $$
declare
  payload jsonb;
begin
  select to_jsonb(public_row)
  into payload
  from public.get_public_data_request('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') as public_row;

  perform pg_temp.assert_true(payload is not null, 'valid request code must return one row');
  perform pg_temp.assert_true(
    (select count(*) from jsonb_object_keys(payload)) = 5,
    'public payload must contain exactly five fields'
  );
  perform pg_temp.assert_true(
    payload ?& array[
      'recipient_phone_masked',
      'carrier',
      'product_name',
      'bundle_label',
      'total_usd'
    ],
    'public payload fields changed'
  );
  perform pg_temp.assert_true(
    not payload ?| array[
      'id',
      'requester_user_id',
      'requester_mode',
      'recipient_phone',
      'request_code',
      'public_status',
      'internal_status',
      'payment_status',
      'fulfillment_status',
      'supporter_user_id',
      'supporter_email',
      'completed_order_id'
    ],
    'public payload disclosed a private field'
  );
  perform pg_temp.assert_true(
    payload ->> 'recipient_phone_masked' = '•••• 1234',
    'public payload must mask the recipient phone'
  );
end;
$$;
reset role;

-- Invalid, injection-like, closed, and expired codes reveal no rows.
set local role anon;
do $$
begin
  perform pg_temp.assert_true(
    (select count(*) from public.get_public_data_request('not-a-valid-code')) = 0,
    'invalid code returned data'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.get_public_data_request(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'' or true --'
    )) = 0,
    'injection-like code returned data'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.get_public_data_request(
      'cccccccccccccccccccccccccccccccc'
    )) = 0,
    'closed request returned data'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.get_public_data_request(
      'dddddddddddddddddddddddddddddddd'
    )) = 0,
    'expired request returned data'
  );
end;
$$;
reset role;

-- Authenticated owners retain full table access to all of their records, but
-- cannot read another user's row and cannot use the public RPC to expose a
-- closed record.
select set_config(
  'request.jwt.claim.sub',
  '10000000-0000-4000-8000-000000000001',
  true
);
select set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;
do $$
begin
  perform pg_temp.assert_true(
    (select count(*) from public.data_requests) = 3,
    'owner must read exactly their three records'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.data_requests where request_code =
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') = 0,
    'owner read an unrelated record'
  );
  perform pg_temp.assert_true(
    (select count(*) from public.get_public_data_request(
      'cccccccccccccccccccccccccccccccc'
    )) = 0,
    'authenticated caller bypassed public RPC status restriction'
  );
end;
$$;
reset role;

-- Trusted checkout code using service_role can still resolve the complete
-- open request by code; the public RPC restriction does not break it.
set local role service_role;
do $$
begin
  perform pg_temp.assert_true(
    (select count(*) from public.data_requests where request_code =
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') = 1,
    'service-role checkout lookup lost access'
  );
end;
$$;
reset role;

rollback;

\echo 'data_requests privacy regression tests: PASS'
