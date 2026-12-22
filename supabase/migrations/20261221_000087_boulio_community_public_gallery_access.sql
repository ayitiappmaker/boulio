BEGIN;

-- Expose only public gallery metadata.
-- The function retains its existing visibility restrictions
-- and returns image identifiers and positions, never image bytes.

ALTER FUNCTION public.community_get_public_gallery(uuid)
    SECURITY DEFINER;

REVOKE ALL ON FUNCTION
    public.community_get_public_gallery(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.community_get_public_gallery(uuid)
TO anon, authenticated, service_role;

COMMIT;
