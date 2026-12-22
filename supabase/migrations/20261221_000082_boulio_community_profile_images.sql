BEGIN;

CREATE TABLE public.community_profile_images (
    profile_id uuid PRIMARY KEY
        REFERENCES public.community_profiles(id)
        ON DELETE CASCADE,

    image_data bytea NOT NULL
        CHECK (
            octet_length(image_data)
            BETWEEN 1 AND 256000
        ),

    content_type text NOT NULL
        CHECK (
            content_type IN (
                'image/jpeg',
                'image/png',
                'image/webp'
            )
        ),

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.community_profile_images
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_profile_images
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.community_profile_images
    TO service_role;


CREATE FUNCTION public.community_store_profile_image(
    p_profile_id uuid,
    p_image_data bytea,
    p_content_type text,
    p_photo_url text
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF p_photo_url IS NULL
        OR p_photo_url !~ '^https://[^[:space:]]+$'
    THEN
        RAISE EXCEPTION 'Invalid profile image URL';
    END IF;

    PERFORM 1
    FROM public.community_profiles
    WHERE id = p_profile_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Community profile not found';
    END IF;

    INSERT INTO public.community_profile_images (
        profile_id,
        image_data,
        content_type
    )
    VALUES (
        p_profile_id,
        p_image_data,
        p_content_type
    )
    ON CONFLICT (profile_id)
    DO UPDATE SET
        image_data = EXCLUDED.image_data,
        content_type = EXCLUDED.content_type,
        updated_at = now();

    UPDATE public.community_profiles
    SET photo_url = p_photo_url
    WHERE id = p_profile_id;
END;
$$;

CREATE FUNCTION public.community_remove_profile_image(
    p_profile_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM 1
    FROM public.community_profiles
    WHERE id = p_profile_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Community profile not found';
    END IF;

    DELETE FROM public.community_profile_images
    WHERE profile_id = p_profile_id;

    UPDATE public.community_profiles
    SET photo_url = NULL
    WHERE id = p_profile_id;
END;
$$;

CREATE FUNCTION public.community_get_public_profile_image(
    p_profile_id uuid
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
    FROM public.community_profile_images AS i
    JOIN public.community_profiles AS p
        ON p.id = i.profile_id
    WHERE p.id = p_profile_id
        AND p.publication_status = 'published'
        AND public.community_is_enabled()
        AND public.community_has_public_consent(p.id);
$$;

REVOKE ALL ON FUNCTION
    public.community_store_profile_image(uuid, bytea, text, text),
    public.community_remove_profile_image(uuid),
    public.community_get_public_profile_image(uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.community_store_profile_image(uuid, bytea, text, text),
    public.community_remove_profile_image(uuid),
    public.community_get_public_profile_image(uuid)
TO service_role;

COMMIT;
