BEGIN;

CREATE FUNCTION public.community_get_admin_gallery(
    p_profile_id uuid
)
RETURNS TABLE (
    image_id uuid,
    "position" smallint,
    content_type text,
    created_at timestamptz,
    updated_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT
        i.id,
        i.position,
        i.content_type,
        i.created_at,
        i.updated_at
    FROM public.community_profile_gallery_images AS i
    WHERE i.profile_id = p_profile_id
    ORDER BY i.position;
$$;


CREATE FUNCTION public.community_get_public_gallery(
    p_profile_id uuid
)
RETURNS TABLE (
    image_id uuid,
    "position" smallint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT
        i.id,
        i.position
    FROM public.community_profile_gallery_images AS i
    JOIN public.community_profiles AS p
        ON p.id = i.profile_id
    WHERE p.id = p_profile_id
        AND p.publication_status = 'published'
        AND public.community_is_enabled()
        AND public.community_has_public_consent(p.id)
    ORDER BY i.position;
$$;


CREATE FUNCTION public.community_get_public_gallery_image(
    p_image_id uuid
)
RETURNS TABLE (
    image_data bytea,
    content_type text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT
        i.image_data,
        i.content_type
    FROM public.community_profile_gallery_images AS i
    JOIN public.community_profiles AS p
        ON p.id = i.profile_id
    WHERE i.id = p_image_id
        AND p.publication_status = 'published'
        AND public.community_is_enabled()
        AND public.community_has_public_consent(p.id);
$$;


REVOKE ALL ON FUNCTION
    public.community_get_admin_gallery(uuid),
    public.community_get_public_gallery(uuid),
    public.community_get_public_gallery_image(uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.community_get_admin_gallery(uuid),
    public.community_get_public_gallery(uuid),
    public.community_get_public_gallery_image(uuid)
TO service_role;

COMMIT;
