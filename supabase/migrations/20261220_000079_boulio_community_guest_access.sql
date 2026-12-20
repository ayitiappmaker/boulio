BEGIN;

DROP POLICY community_profiles_beta_read
ON public.community_profiles;

REVOKE ALL ON TABLE public.community_profiles
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.community_profiles
TO anon, authenticated;

CREATE POLICY community_profiles_public_read
ON public.community_profiles
FOR SELECT
TO anon, authenticated
USING (
    publication_status = 'published'
    AND public.community_is_enabled()
);

COMMIT;
