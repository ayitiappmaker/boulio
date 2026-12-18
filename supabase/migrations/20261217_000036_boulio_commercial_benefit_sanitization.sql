BEGIN;

CREATE FUNCTION public.commercial_sanitize_benefits(
    p_benefits jsonb
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'type', benefit->'type',
                'unit', benefit->'unit',
                'unit_type', benefit->'unit_type',
                'amount', jsonb_build_object(
                    'base', benefit->'amount'->'base',
                    'promotion_bonus',
                        benefit->'amount'->'promotion_bonus',
                    'total_excluding_tax',
                        benefit->'amount'->'total_excluding_tax',
                    'total_including_tax',
                        benefit->'amount'->'total_including_tax'
                )
            )
            ORDER BY position
        ),
        '[]'::jsonb
    )
    FROM jsonb_array_elements(p_benefits)
        WITH ORDINALITY AS b(benefit, position);
$$;

REVOKE ALL ON FUNCTION
    public.commercial_sanitize_benefits(jsonb)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_sanitize_benefits(jsonb)
    TO service_role;

DO $$
DECLARE
    v_definition text;
    v_updated text;
BEGIN
    v_definition := pg_get_functiondef(
        'public.commercial_get_catalog(uuid)'::regprocedure
    );

    v_updated := replace(
        v_definition,
        '''recipient_benefits'', v_product.recipient_benefits',
        '''recipient_benefits'', public.commercial_sanitize_benefits(v_product.recipient_benefits)'
    );

    IF v_updated = v_definition THEN
        RAISE EXCEPTION 'CATALOG_SANITIZATION_PATCH_FAILED';
    END IF;

    EXECUTE v_updated;
END;
$$;

COMMIT;
