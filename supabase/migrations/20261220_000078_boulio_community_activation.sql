BEGIN;

CREATE TABLE public.community_activation_controls (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.community_activation_controls (singleton, enabled)
VALUES (true, false);

ALTER TABLE public.community_activation_controls
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.community_activation_controls
FROM PUBLIC, anon, authenticated;

GRANT SELECT, UPDATE
ON TABLE public.community_activation_controls
TO service_role;

CREATE FUNCTION public.community_is_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(
        (
            SELECT enabled
            FROM public.community_activation_controls
            WHERE singleton = true
        ),
        false
    );
$$;

REVOKE ALL ON FUNCTION public.community_is_enabled()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.community_is_enabled()
TO anon, authenticated, service_role;

COMMIT;
