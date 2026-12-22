BEGIN;

CREATE TABLE public.community_profile_gallery_images (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    profile_id uuid NOT NULL
        REFERENCES public.community_profiles(id)
        ON DELETE CASCADE,

    position smallint NOT NULL
        CHECK (position BETWEEN 1 AND 5),

    image_data bytea NOT NULL
        CHECK (
            octet_length(image_data)
            BETWEEN 1 AND 256000
        ),

    content_type text NOT NULL
        CHECK (content_type = 'image/jpeg'),

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT community_gallery_unique_position
        UNIQUE (profile_id, position)
        DEFERRABLE INITIALLY IMMEDIATE
);

ALTER TABLE public.community_profile_gallery_images
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_profile_gallery_images
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON TABLE public.community_profile_gallery_images
    TO service_role;

COMMIT;
