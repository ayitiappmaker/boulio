BEGIN;

-- Existing consent records were collected for a restricted pilot. They do not
-- authorize publication to the public directory.
ALTER TABLE public.community_profile_consents
  ADD COLUMN public_display_consent boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.community_profile_publication_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF new.publication_status = 'published' AND NOT EXISTS (
    SELECT 1 FROM public.community_profile_consents
    WHERE profile_id = new.id AND public_display_consent IS TRUE
  ) THEN
    RAISE EXCEPTION 'Public-display consent is required before publication';
  END IF;
  new.updated_at := now();
  RETURN new;
END;
$$;

CREATE FUNCTION public.community_public_consent_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF old.public_display_consent IS TRUE AND new.public_display_consent IS NOT TRUE
     AND EXISTS (SELECT 1 FROM public.community_profiles
                 WHERE id = old.profile_id AND publication_status = 'published') THEN
    RAISE EXCEPTION 'Unpublish profile before revoking public-display consent';
  END IF;
  RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION public.community_public_consent_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER community_public_consent_guard
BEFORE UPDATE ON public.community_profile_consents
FOR EACH ROW EXECUTE FUNCTION public.community_public_consent_guard();

CREATE FUNCTION public.community_has_public_consent(target_profile_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.community_profile_consents
                 WHERE profile_id = target_profile_id AND public_display_consent IS TRUE);
$$;
REVOKE ALL ON FUNCTION public.community_has_public_consent(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.community_has_public_consent(uuid) TO anon, authenticated, service_role;

DROP POLICY community_profiles_public_read ON public.community_profiles;
CREATE POLICY community_profiles_public_read ON public.community_profiles
FOR SELECT TO anon, authenticated
USING (
  publication_status = 'published'
  AND public.community_is_enabled()
  AND public.community_has_public_consent(id)
);

COMMIT;
