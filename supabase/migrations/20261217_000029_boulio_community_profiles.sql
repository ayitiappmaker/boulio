-- Pilot listings are managed by the backend role after documented provider consent.
create table public.community_profiles (
  id uuid primary key default gen_random_uuid(),
  professional_name text not null check (length(btrim(professional_name)) between 1 and 120),
  business_name text check (business_name is null or length(btrim(business_name)) between 1 and 120),
  photo_url text check (photo_url is null or photo_url ~ '^https://[^[:space:]]+$'),
  category text not null check (category in ('food','barbers','beauty','automotive','professional','other')),
  subcategory text not null check (length(btrim(subcategory)) between 1 and 80),
  city text not null check (length(btrim(city)) between 1 and 100),
  state text not null check (state ~ '^[A-Z]{2}$'),
  service_description text not null check (length(btrim(service_description)) between 1 and 1000),
  service_area text,
  about text,
  services jsonb not null default '[]'::jsonb check (jsonb_typeof(services) = 'array'),
  languages_spoken text[] not null default '{}',
  phone_number text check (phone_number is null or phone_number ~ '^\+?[0-9 ()-]{7,25}$'),
  whatsapp_number text check (whatsapp_number is null or whatsapp_number ~ '^\+?[0-9 ()-]{7,25}$'),
  website_url text check (website_url is null or website_url ~ '^https://[^[:space:]]+$'),
  share_url text check (share_url is null or share_url ~ '^https://[^[:space:]]+$'),
  publication_status text not null default 'draft' check (publication_status in ('draft','published','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Consent evidence is deliberately separate from the public listing projection.
create table public.community_profile_consents (
  profile_id uuid primary key references public.community_profiles(id) on delete restrict,
  consent_record text not null check (length(btrim(consent_record)) between 1 and 1000),
  consented_at timestamptz not null,
  recorded_at timestamptz not null default now()
);

create function public.community_profile_publication_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.publication_status = 'published' and not exists (
    select 1 from public.community_profile_consents where profile_id = new.id
  ) then
    raise exception 'Provider consent is required before publication';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.community_profile_publication_guard() from public, anon, authenticated;
create trigger community_profile_publication_guard
before insert or update on public.community_profiles
for each row execute function public.community_profile_publication_guard();

create function public.community_profile_consent_delete_guard() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if exists (select 1 from public.community_profiles
             where id = old.profile_id and publication_status = 'published') then
    raise exception 'Unpublish profile before removing consent';
  end if;
  return old;
end;
$$;
revoke all on function public.community_profile_consent_delete_guard() from public, anon, authenticated;
create trigger community_profile_consent_delete_guard
before delete on public.community_profile_consents
for each row execute function public.community_profile_consent_delete_guard();

create index community_profiles_published_location_idx
  on public.community_profiles (city, state, category) where publication_status = 'published';

alter table public.community_profiles enable row level security;
alter table public.community_profile_consents enable row level security;
revoke all on public.community_profiles, public.community_profile_consents from public;
create policy community_profiles_published_read on public.community_profiles
  for select to anon, authenticated using (publication_status = 'published');
grant select on public.community_profiles to anon, authenticated;
grant select, insert, update, delete on public.community_profiles to service_role;
grant select, insert, update, delete on public.community_profile_consents to service_role;
-- No consumer write policy and no consumer consent-table policy or grants.
revoke all on public.community_profile_consents from anon, authenticated;
revoke insert, update, delete on public.community_profiles from anon, authenticated;
