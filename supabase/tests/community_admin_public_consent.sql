\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'boulio_sandbox' THEN RAISE EXCEPTION 'Sandbox only'; END IF;
END $$;
INSERT INTO public.community_profiles
  (id, professional_name, category, subcategory, city, state, service_description)
VALUES ('77777777-7777-4777-8777-777777777777', 'Synthetic Admin Test', 'professional', 'tax_services', 'Evansville', 'IN', 'Synthetic');
INSERT INTO public.community_profile_consents (profile_id, consent_record, consented_at)
VALUES ('77777777-7777-4777-8777-777777777777', 'Restricted beta only', now());
DO $$ BEGIN
  BEGIN
    UPDATE public.community_profiles SET publication_status='published'
    WHERE id='77777777-7777-4777-8777-777777777777';
    RAISE EXCEPTION 'Restricted consent published';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Restricted consent published' THEN RAISE; END IF;
  END;
END $$;
UPDATE public.community_profile_consents SET public_display_consent=true
WHERE profile_id='77777777-7777-4777-8777-777777777777';
UPDATE public.community_profiles SET publication_status='published'
WHERE id='77777777-7777-4777-8777-777777777777';
UPDATE public.community_activation_controls SET enabled=true WHERE singleton=true;
SET LOCAL ROLE anon;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.community_profiles WHERE id='77777777-7777-4777-8777-777777777777') <> 1
     OR has_table_privilege('anon','public.community_profiles','INSERT')
     OR has_table_privilege('anon','public.community_profile_consents','SELECT') THEN
    RAISE EXCEPTION 'Consumer authorization failed';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  BEGIN
    UPDATE public.community_profile_consents SET public_display_consent=false
    WHERE profile_id='77777777-7777-4777-8777-777777777777';
    RAISE EXCEPTION 'Published consent revoked';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Published consent revoked' THEN RAISE; END IF;
  END;
END $$;
UPDATE public.community_profiles SET publication_status='draft'
WHERE id='77777777-7777-4777-8777-777777777777';
UPDATE public.community_profile_consents SET public_display_consent=false
WHERE profile_id='77777777-7777-4777-8777-777777777777';
SET LOCAL ROLE anon;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.community_profiles WHERE id='77777777-7777-4777-8777-777777777777')
  THEN RAISE EXCEPTION 'Draft exposed'; END IF;
END $$;
RESET ROLE;
ROLLBACK;
