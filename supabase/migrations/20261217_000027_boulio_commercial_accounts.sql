begin;

create table public.commercial_accounts (
    id uuid primary key default gen_random_uuid(),
    account_type text not null
        check (account_type in ('retailer', 'operator')),
    business_name text not null
        check (length(trim(business_name)) > 0),
    contact_email text not null,
    contact_phone text,
    business_address text,
    city text,
    state text,
    postal_code text,
    country text not null default 'US'
        check (country = 'US'),
    currency text not null default 'USD'
        check (currency = 'USD'),
    status text not null default 'pending'
        check (status in (
            'pending', 'active', 'suspended', 'rejected'
        )),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table public.commercial_memberships (
    id uuid primary key default gen_random_uuid(),
    account_id uuid not null
        references public.commercial_accounts(id)
        on delete restrict,
    user_id uuid not null
        references auth.users(id)
        on delete restrict,
    role text not null
        check (role in ('owner', 'agent')),
    status text not null default 'pending'
        check (status in ('pending', 'active', 'suspended')),
    created_at timestamptz not null default now(),
    unique (account_id, user_id),
    unique (account_id, id)
);

create table public.commercial_agents (
    id uuid primary key default gen_random_uuid(),
    operator_account_id uuid not null
        references public.commercial_accounts(id)
        on delete restrict,
    membership_id uuid not null unique,
    display_name text not null
        check (length(trim(display_name)) > 0),
    status text not null default 'pending'
        check (status in ('pending', 'active', 'suspended')),
    created_at timestamptz not null default now(),
    foreign key (operator_account_id, membership_id)
        references public.commercial_memberships(account_id, id)
        on delete restrict
);

create index commercial_memberships_user_idx
    on public.commercial_memberships(user_id);

create index commercial_agents_operator_idx
    on public.commercial_agents(operator_account_id);

alter table public.commercial_accounts
    enable row level security;

alter table public.commercial_memberships
    enable row level security;

alter table public.commercial_agents
    enable row level security;

revoke all on table
    public.commercial_accounts,
    public.commercial_memberships,
    public.commercial_agents
from public, anon, authenticated, service_role;

grant select, insert, update on table
    public.commercial_accounts,
    public.commercial_memberships,
    public.commercial_agents
to service_role;


-- Enforce commercial account hierarchy declaratively.

alter table public.commercial_accounts
    add constraint commercial_accounts_id_type_unique
    unique (id, account_type);

alter table public.commercial_memberships
    add column account_type text not null
        check (account_type in ('retailer', 'operator')),
    add constraint commercial_memberships_account_type_fk
        foreign key (account_id, account_type)
        references public.commercial_accounts(id, account_type)
        on delete restrict,
    add constraint commercial_memberships_agent_type_check
        check (role <> 'agent' or account_type = 'operator'),
    add constraint commercial_memberships_role_unique
        unique (account_id, id, role);

alter table public.commercial_agents
    add column membership_role text not null default 'agent'
        check (membership_role = 'agent'),
    add constraint commercial_agents_role_guard
        foreign key (
            operator_account_id,
            membership_id,
            membership_role
        )
        references public.commercial_memberships(
            account_id,
            id,
            role
        )
        on delete restrict;


-- Authorized commercial account access.

create function public.commercial_has_access(
    p_account_id uuid,
    p_owner_only boolean default false
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from public.commercial_memberships m
        join public.commercial_accounts a
          on a.id = m.account_id
        where m.account_id = p_account_id
          and m.user_id = auth.uid()
          and m.status = 'active'
          and a.status = 'active'
          and (not p_owner_only or m.role = 'owner')
          and (
              m.role = 'owner'
              or (
                  m.role = 'agent'
                  and exists (
                      select 1
                      from public.commercial_agents ag
                      where ag.membership_id = m.id
                        and ag.operator_account_id = m.account_id
                        and ag.status = 'active'
                  )
              )
          )
    );
$$;

revoke all on function
    public.commercial_has_access(uuid, boolean)
from public, anon, authenticated;

grant execute on function
    public.commercial_has_access(uuid, boolean)
to authenticated, service_role;

grant select on table
    public.commercial_accounts,
    public.commercial_memberships,
    public.commercial_agents
to authenticated;

create policy commercial_accounts_read
on public.commercial_accounts
for select
to authenticated
using (
    public.commercial_has_access(id, false)
);

create policy commercial_memberships_read
on public.commercial_memberships
for select
to authenticated
using (
    public.commercial_has_access(account_id, false)
    and (
        user_id = auth.uid()
        or public.commercial_has_access(account_id, true)
    )
);

create policy commercial_agents_read
on public.commercial_agents
for select
to authenticated
using (
    public.commercial_has_access(operator_account_id, false)
    and (
        public.commercial_has_access(operator_account_id, true)
        or exists (
            select 1
            from public.commercial_memberships m
            where m.id = membership_id
              and m.account_id = operator_account_id
              and m.user_id = auth.uid()
              and m.status = 'active'
        )
    )
);

commit;
