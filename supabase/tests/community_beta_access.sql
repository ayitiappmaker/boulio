\set ON_ERROR_STOP on
begin;

do $$
begin
  if current_database() <> 'boulio_sandbox' then
    raise exception 'Community beta test runs only in boulio_sandbox';
  end if;
end;
$$;

insert into auth.users (id, is_anonymous) values
  ('33333333-3333-4333-8333-333333333333', false),
  ('44444444-4444-4444-8444-444444444444', false);
insert into public.community_profiles
  (id, professional_name, category, subcategory, city, state, service_description)
values
  ('55555555-5555-4555-8555-555555555555', 'Synthetic Published', 'professional', 'tax_services', 'Evansville', 'IN', 'Synthetic test'),
  ('66666666-6666-4666-8666-666666666666', 'Synthetic Draft', 'professional', 'tax_services', 'Evansville', 'IN', 'Synthetic test');
insert into public.community_profile_consents (profile_id, consent_record, consented_at)
values ('55555555-5555-4555-8555-555555555555', 'Synthetic local test', now());
update public.community_profiles set publication_status = 'published'
where id = '55555555-5555-4555-8555-555555555555';

do $$
begin
  if has_table_privilege('anon', 'public.community_profiles', 'SELECT')
     or has_table_privilege('authenticated', 'public.community_profiles', 'UPDATE')
     or has_table_privilege('authenticated', 'public.community_beta_testers', 'SELECT')
     or has_table_privilege('authenticated', 'public.community_profile_consents', 'SELECT') then
    raise exception 'Consumer grants are too broad';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","is_anonymous":false}', true);
do $$ begin
  if public.community_beta_eligible() or exists (
    select 1 from public.community_profiles where id = '55555555-5555-4555-8555-555555555555'
  ) then raise exception 'Unlisted tester could read'; end if;
end $$;
reset role;

insert into public.community_beta_testers (user_id)
values ('33333333-3333-4333-8333-333333333333');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","is_anonymous":false}', true);
do $$ begin
  if not public.community_beta_eligible()
     or (select count(*) from public.community_profiles where id in
       ('55555555-5555-4555-8555-555555555555','66666666-6666-4666-8666-666666666666')) <> 1 then
    raise exception 'Allowlisted tester visibility incorrect';
  end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","is_anonymous":true}', true);
do $$ begin
  if public.community_beta_eligible() then raise exception 'Anonymous tester could read'; end if;
end $$;
reset role;

update public.community_beta_testers set enabled = false
where user_id = '33333333-3333-4333-8333-333333333333';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","is_anonymous":false}', true);
do $$ begin
  if public.community_beta_eligible() or exists (
    select 1 from public.community_profiles where id = '55555555-5555-4555-8555-555555555555'
  ) then raise exception 'Revoked tester could read'; end if;
end $$;
reset role;

rollback;
