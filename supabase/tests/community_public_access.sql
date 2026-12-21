\set ON_ERROR_STOP on

BEGIN;

DO $$ BEGIN
  IF current_database() <> 'boulio_sandbox' THEN
    RAISE EXCEPTION 'Sandbox only';
  END IF;

  IF public.community_is_enabled() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Community must be disabled before testing';
  END IF;

  RAISE NOTICE 'PASS: Community initially disabled';
END $$;

INSERT INTO public.community_profiles
  (id, professional_name, category, subcategory,
   city, state, service_description)
VALUES
  ('55555555-5555-4555-8555-555555555555',
   'Synthetic Published', 'professional', 'tax_services',
   'Evansville', 'IN', 'Synthetic test'),
  ('66666666-6666-4666-8666-666666666666',
   'Synthetic Draft', 'professional', 'tax_services',
   'Evansville', 'IN', 'Synthetic test'),
  ('88888888-8888-4888-8888-888888888888',
   'Synthetic Archived', 'professional', 'tax_services',
   'Evansville', 'IN', 'Synthetic test');

INSERT INTO public.community_profile_consents
  (profile_id, consent_record, consented_at, public_display_consent)
VALUES
  ('55555555-5555-4555-8555-555555555555',
   'Synthetic sandbox public consent', now(), true);

UPDATE public.community_profiles
SET publication_status = 'published'
WHERE id = '55555555-5555-4555-8555-555555555555';

UPDATE public.community_profiles
SET publication_status = 'archived'
WHERE id = '88888888-8888-4888-8888-888888888888';

DO $$
DECLARE
  consumer text;
  privilege text;
  protected_table text;
BEGIN
  FOREACH consumer IN ARRAY ARRAY['anon', 'authenticated']
  LOOP
    IF NOT has_table_privilege(
      consumer, 'public.community_profiles', 'SELECT'
    ) THEN
      RAISE EXCEPTION 'Missing profile read grant: %', consumer;
    END IF;

    FOREACH privilege IN ARRAY ARRAY[
      'INSERT', 'UPDATE', 'DELETE',
      'TRUNCATE', 'TRIGGER', 'REFERENCES'
    ]
    LOOP
      IF has_table_privilege(
        consumer, 'public.community_profiles', privilege
      ) THEN
        RAISE EXCEPTION 'Unexpected grant: % %',
          consumer, privilege;
      END IF;
    END LOOP;

    FOREACH protected_table IN ARRAY ARRAY[
      'public.community_profile_consents',
      'public.community_beta_testers',
      'public.community_activation_controls'
    ]
    LOOP
      FOREACH privilege IN ARRAY ARRAY[
        'SELECT', 'INSERT', 'UPDATE', 'DELETE',
        'TRUNCATE', 'TRIGGER', 'REFERENCES'
      ]
      LOOP
        IF has_table_privilege(
          consumer, protected_table, privilege
        ) THEN
          RAISE EXCEPTION 'Protected table grant: % % %',
            consumer, protected_table, privilege;
        END IF;
      END LOOP;
    END LOOP;

    IF NOT has_function_privilege(
      consumer, 'public.community_is_enabled()', 'EXECUTE'
    ) THEN
      RAISE EXCEPTION 'Missing activation RPC grant';
    END IF;
  END LOOP;

  RAISE NOTICE 'PASS: Consumer privileges restricted';
END $$;

SET LOCAL ROLE anon;

DO $$ BEGIN
  IF public.community_is_enabled() IS DISTINCT FROM false
    OR EXISTS (SELECT 1 FROM public.community_profiles)
  THEN
    RAISE EXCEPTION 'Disabled Community exposed to guests';
  END IF;

  RAISE NOTICE 'PASS: Disabled guest access denied';
END $$;

RESET ROLE;

SET LOCAL ROLE authenticated;

DO $$ BEGIN
  IF public.community_is_enabled() IS DISTINCT FROM false
    OR EXISTS (SELECT 1 FROM public.community_profiles)
  THEN
    RAISE EXCEPTION 'Disabled Community exposed to authenticated users';
  END IF;

  RAISE NOTICE 'PASS: Disabled authenticated access denied';
END $$;

RESET ROLE;

SET LOCAL ROLE service_role;

UPDATE public.community_activation_controls
SET enabled = true
WHERE singleton = true;

RESET ROLE;

SET LOCAL ROLE anon;

DO $$ BEGIN
  IF public.community_is_enabled() IS DISTINCT FROM true
    OR NOT EXISTS (
      SELECT 1 FROM public.community_profiles
      WHERE id = '55555555-5555-4555-8555-555555555555'
    )
    OR EXISTS (
      SELECT 1 FROM public.community_profiles
      WHERE publication_status <> 'published'
    )
  THEN
    RAISE EXCEPTION 'Guest publication visibility incorrect';
  END IF;

  RAISE NOTICE 'PASS: Guests see published profiles only';
END $$;

RESET ROLE;

SET LOCAL ROLE authenticated;

DO $$ BEGIN
  IF public.community_is_enabled() IS DISTINCT FROM true
    OR NOT EXISTS (
      SELECT 1 FROM public.community_profiles
      WHERE id = '55555555-5555-4555-8555-555555555555'
    )
    OR EXISTS (
      SELECT 1 FROM public.community_profiles
      WHERE publication_status <> 'published'
    )
  THEN
    RAISE EXCEPTION 'Authenticated publication visibility incorrect';
  END IF;

  RAISE NOTICE 'PASS: Authenticated users see published profiles only';
END $$;

RESET ROLE;

SET LOCAL ROLE service_role;

UPDATE public.community_activation_controls
SET enabled = false
WHERE singleton = true;

RESET ROLE;

SET LOCAL ROLE anon;

DO $$ BEGIN
  IF public.community_is_enabled() IS DISTINCT FROM false
    OR EXISTS (SELECT 1 FROM public.community_profiles)
  THEN
    RAISE EXCEPTION 'Guest access survived deactivation';
  END IF;

  RAISE NOTICE 'PASS: Guest access revoked immediately';
END $$;

RESET ROLE;

SET LOCAL ROLE authenticated;

DO $$ BEGIN
  IF public.community_is_enabled() IS DISTINCT FROM false
    OR EXISTS (SELECT 1 FROM public.community_profiles)
  THEN
    RAISE EXCEPTION 'Authenticated access survived deactivation';
  END IF;

  RAISE NOTICE 'PASS: Authenticated access revoked immediately';
END $$;

RESET ROLE;

DELETE FROM public.community_activation_controls
WHERE singleton = true;

DO $$ BEGIN
  IF public.community_is_enabled() IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Missing activation configuration failed open';
  END IF;

  RAISE NOTICE 'PASS: Missing activation configuration fails closed';
END $$;

ROLLBACK;
