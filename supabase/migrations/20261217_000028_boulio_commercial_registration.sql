begin;

-- Track registration requests for safe, user-scoped retries.

create table public.commercial_registration_requests (
    user_id uuid not null
        references auth.users(id) on delete restrict,
    request_id uuid not null,
    request_payload jsonb not null,
    account_id uuid not null unique
        references public.commercial_accounts(id) on delete restrict,
    created_at timestamptz not null default now(),
    primary key (user_id, request_id)
);

alter table public.commercial_registration_requests
    enable row level security;

revoke all on table public.commercial_registration_requests
from public, anon, authenticated, service_role;

-- Atomic commercial account registration.

create function public.register_commercial_account(
    p_user_id uuid,
    p_request_id uuid,
    p_account_type text,
    p_business_name text,
    p_contact_email text,
    p_contact_phone text,
    p_business_address text,
    p_city text,
    p_state text,
    p_postal_code text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_account_id uuid;
    v_payload jsonb;
    v_existing_payload jsonb;
begin
    if p_user_id is null or p_request_id is null then
        raise exception 'Registration identity required'
            using errcode = '22023';
    end if;

    if not exists (
        select 1
        from auth.users
        where id = p_user_id
    ) then
        raise exception 'Invalid registration user'
            using errcode = '22023';
    end if;

    if p_account_type is null
       or p_account_type not in ('retailer', 'operator') then
        raise exception 'Invalid commercial account type'
            using errcode = '22023';
    end if;

    if nullif(trim(p_business_name), '') is null
       or length(trim(p_business_name)) > 200 then
        raise exception 'Invalid business name'
            using errcode = '22023';
    end if;

    if nullif(trim(p_contact_email), '') is null
       or length(trim(p_contact_email)) > 254
       or trim(p_contact_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    then
        raise exception 'Invalid contact email'
            using errcode = '22023';
    end if;

    if length(coalesce(trim(p_contact_phone), '')) > 40
       or length(coalesce(trim(p_business_address), '')) > 300
       or length(coalesce(trim(p_city), '')) > 100
       or length(coalesce(trim(p_state), '')) > 100
       or length(coalesce(trim(p_postal_code), '')) > 20
    then
        raise exception 'Invalid contact information length'
            using errcode = '22023';
    end if;

    v_payload := jsonb_build_object(
        'account_type', p_account_type,
        'business_name', trim(p_business_name),
        'contact_email', lower(trim(p_contact_email)),
        'contact_phone', nullif(trim(p_contact_phone), ''),
        'business_address', nullif(trim(p_business_address), ''),
        'city', nullif(trim(p_city), ''),
        'state', nullif(trim(p_state), ''),
        'postal_code', nullif(trim(p_postal_code), '')
    );

    -- Serialize retries for the same user and request.
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            p_user_id::text || ':' || p_request_id::text,
            0
        )
    );

    select r.account_id, r.request_payload
    into v_account_id, v_existing_payload
    from public.commercial_registration_requests r
    where r.user_id = p_user_id
      and r.request_id = p_request_id;

    if found then
        if v_existing_payload is distinct from v_payload then
            raise exception 'Registration request conflict'
                using errcode = '22023';
        end if;

        return v_account_id;
    end if;

    insert into public.commercial_accounts (
        account_type,
        business_name,
        contact_email,
        contact_phone,
        business_address,
        city,
        state,
        postal_code,
        country,
        currency,
        status
    )
    values (
        v_payload->>'account_type',
        v_payload->>'business_name',
        v_payload->>'contact_email',
        v_payload->>'contact_phone',
        v_payload->>'business_address',
        v_payload->>'city',
        v_payload->>'state',
        v_payload->>'postal_code',
        'US',
        'USD',
        'pending'
    )
    returning id into v_account_id;

    insert into public.commercial_memberships (
        account_id,
        user_id,
        account_type,
        role,
        status
    )
    values (
        v_account_id,
        p_user_id,
        p_account_type,
        'owner',
        'pending'
    );

    insert into public.commercial_registration_requests (
        user_id,
        request_id,
        request_payload,
        account_id
    )
    values (
        p_user_id,
        p_request_id,
        v_payload,
        v_account_id
    );

    return v_account_id;
end;
$$;

revoke all on function public.register_commercial_account(
    uuid, uuid, text, text, text,
    text, text, text, text, text
)
from public, anon, authenticated, service_role;

grant execute on function public.register_commercial_account(
    uuid, uuid, text, text, text,
    text, text, text, text, text
)
to service_role;

commit;
