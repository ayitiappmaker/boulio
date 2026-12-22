BEGIN;

CREATE FUNCTION public.community_lock_gallery_profile(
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
END;
$$;


CREATE FUNCTION public.community_add_gallery_image(
    p_profile_id uuid,
    p_image_data bytea
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_position smallint;
    v_image_id uuid;
BEGIN
    PERFORM public.community_lock_gallery_profile(p_profile_id);

    SELECT s.position
    INTO v_position
    FROM generate_series(1, 5) AS s(position)
    WHERE NOT EXISTS (
        SELECT 1
        FROM public.community_profile_gallery_images AS i
        WHERE i.profile_id = p_profile_id
            AND i.position = s.position
    )
    ORDER BY s.position
    LIMIT 1;

    IF v_position IS NULL THEN
        RAISE EXCEPTION 'Gallery image limit reached';
    END IF;

    INSERT INTO public.community_profile_gallery_images (
        profile_id,
        position,
        image_data,
        content_type
    )
    VALUES (
        p_profile_id,
        v_position,
        p_image_data,
        'image/jpeg'
    )
    RETURNING id INTO v_image_id;

    RETURN v_image_id;
END;
$$;


CREATE FUNCTION public.community_replace_gallery_image(
    p_profile_id uuid,
    p_image_id uuid,
    p_image_data bytea
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM public.community_lock_gallery_profile(p_profile_id);

    UPDATE public.community_profile_gallery_images
    SET image_data = p_image_data,
        updated_at = now()
    WHERE id = p_image_id
        AND profile_id = p_profile_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gallery image not found';
    END IF;
END;
$$;


CREATE FUNCTION public.community_remove_gallery_image(
    p_profile_id uuid,
    p_image_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    PERFORM public.community_lock_gallery_profile(p_profile_id);

    DELETE FROM public.community_profile_gallery_images
    WHERE id = p_image_id
        AND profile_id = p_profile_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gallery image not found';
    END IF;
END;
$$;


CREATE FUNCTION public.community_reorder_gallery_images(
    p_profile_id uuid,
    p_image_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_count integer;
    v_matched integer;
BEGIN
    PERFORM public.community_lock_gallery_profile(p_profile_id);

    SELECT count(*)
    INTO v_count
    FROM public.community_profile_gallery_images
    WHERE profile_id = p_profile_id;

    IF p_image_ids IS NULL
        OR cardinality(p_image_ids) <> v_count
        OR cardinality(p_image_ids) > 5
    THEN
        RAISE EXCEPTION 'Invalid gallery ordering';
    END IF;

    SELECT count(*)
    INTO v_matched
    FROM public.community_profile_gallery_images
    WHERE profile_id = p_profile_id
        AND id = ANY(p_image_ids);

    IF v_matched <> v_count THEN
        RAISE EXCEPTION 'Invalid gallery image identifiers';
    END IF;

    SET CONSTRAINTS public.community_gallery_unique_position DEFERRED;

    UPDATE public.community_profile_gallery_images AS i
    SET position = ordering.position::smallint,
        updated_at = now()
    FROM unnest(p_image_ids)
        WITH ORDINALITY AS ordering(image_id, position)
    WHERE i.id = ordering.image_id
        AND i.profile_id = p_profile_id;

    SET CONSTRAINTS public.community_gallery_unique_position IMMEDIATE;
END;
$$;


REVOKE ALL ON FUNCTION
    public.community_lock_gallery_profile(uuid),
    public.community_add_gallery_image(uuid, bytea),
    public.community_replace_gallery_image(uuid, uuid, bytea),
    public.community_remove_gallery_image(uuid, uuid),
    public.community_reorder_gallery_images(uuid, uuid[])
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.community_lock_gallery_profile(uuid),
    public.community_add_gallery_image(uuid, bytea),
    public.community_replace_gallery_image(uuid, uuid, bytea),
    public.community_remove_gallery_image(uuid, uuid),
    public.community_reorder_gallery_images(uuid, uuid[])
TO service_role;

COMMIT;
