BEGIN;

CREATE OR REPLACE FUNCTION public.community_store_profile_image(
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
        AND publication_status <> 'archived'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Community profile not found or archived';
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

CREATE OR REPLACE FUNCTION public.community_remove_profile_image(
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
        AND publication_status <> 'archived'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Community profile not found or archived';
    END IF;

    DELETE FROM public.community_profile_images
    WHERE profile_id = p_profile_id;

    UPDATE public.community_profiles
    SET photo_url = NULL
    WHERE id = p_profile_id;
END;
$$;

COMMIT;
