BEGIN;

DO $$
BEGIN
    IF current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'Sandbox database required';
    END IF;
END;
$$;

ALTER TABLE public.community_profiles
DROP CONSTRAINT community_profiles_photo_url_check;

ALTER TABLE public.community_profiles
ADD CONSTRAINT community_profiles_photo_url_check
CHECK (
    photo_url IS NULL
    OR photo_url ~ '^https://[^[:space:]]+$'
    OR (
        current_database() = 'boulio_sandbox'
        AND photo_url =
            'http://localhost:8010/functions/v1/community-profile-image/'
            || id::text
    )
);

DO $$
DECLARE
    definition text;
    original_rule text;
    replacement_rule text;
BEGIN
    definition := pg_get_functiondef(
        'public.community_store_profile_image(uuid,bytea,text,text)'::regprocedure
    );

    original_rule :=
        $rule$p_photo_url !~ '^https://[^[:space:]]+$'$rule$;

    replacement_rule :=
        $rule$(
            p_photo_url !~ '^https://[^[:space:]]+$'
            AND NOT (
                current_database() = 'boulio_sandbox'
                AND p_photo_url =
                    'http://localhost:8010/functions/v1/community-profile-image/'
                    || p_profile_id::text
            )
        )$rule$;

    IF strpos(definition, replacement_rule) > 0 THEN
        RAISE NOTICE 'Sandbox URL support already configured';
    ELSIF strpos(definition, original_rule) > 0 THEN
        EXECUTE replace(
            definition,
            original_rule,
            replacement_rule
        );
    ELSE
        RAISE EXCEPTION 'Expected URL validation rule not found';
    END IF;
END;
$$;

COMMIT;
