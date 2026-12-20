BEGIN;

CREATE TABLE public.commercial_activation_controls (
    singleton boolean PRIMARY KEY DEFAULT true
        CHECK (singleton = true),

    catalog_enabled boolean NOT NULL DEFAULT false,
    funding_enabled boolean NOT NULL DEFAULT false,
    sales_enabled boolean NOT NULL DEFAULT false,
    supplier_submission_enabled boolean NOT NULL DEFAULT false,

    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT commercial_supplier_requires_sales
        CHECK (
            NOT supplier_submission_enabled
            OR sales_enabled
        )
);

INSERT INTO public.commercial_activation_controls (singleton)
VALUES (true);

ALTER TABLE public.commercial_activation_controls
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commercial_activation_controls
FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.commercial_production_capability_enabled(
    p_capability text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(
        (
            SELECT CASE p_capability
                WHEN 'catalog' THEN catalog_enabled
                WHEN 'funding' THEN funding_enabled
                WHEN 'sales' THEN sales_enabled
                WHEN 'supplier_submission'
                    THEN sales_enabled
                         AND supplier_submission_enabled
                ELSE false
            END
            FROM public.commercial_activation_controls
            WHERE singleton = true
        ),
        false
    );
$$;

REVOKE ALL ON FUNCTION
    public.commercial_production_capability_enabled(text)
FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
