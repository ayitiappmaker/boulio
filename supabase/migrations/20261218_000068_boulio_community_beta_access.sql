-- Separate from 000029: an empty administrator-managed allowlist keeps beta
-- profile reads disabled until testers are explicitly enrolled.
create table public.community_beta_testers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.community_beta_testers enable row level security;
revoke all on public.community_beta_testers from public, anon, authenticated;
grant select, insert, update, delete on public.community_beta_testers to service_role;

create function public.community_beta_eligible() returns boolean
language sql stable security definer set search_path = ''
as $$
  select auth.uid() is not null
    and coalesce(auth.jwt() ->> 'is_anonymous', 'false') <> 'true'
    and exists (
      select 1 from public.community_beta_testers
      where user_id = auth.uid() and enabled
    );
$$;
revoke all on function public.community_beta_eligible() from public, anon;
grant execute on function public.community_beta_eligible() to authenticated;

drop policy community_profiles_published_read on public.community_profiles;
create policy community_profiles_beta_read on public.community_profiles
  for select to authenticated
  using (publication_status = 'published' and public.community_beta_eligible());
revoke select on public.community_profiles from anon;
