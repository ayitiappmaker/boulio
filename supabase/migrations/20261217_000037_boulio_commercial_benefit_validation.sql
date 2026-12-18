BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_sanitize_benefits(
    p_benefits jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_benefit jsonb;
    v_amount jsonb;
    v_key text;
    v_value numeric;
    v_type text;
    v_unit text;
    v_unit_type text;
    v_result jsonb := '[]'::jsonb;
BEGIN
    IF jsonb_typeof(p_benefits)
        IS DISTINCT FROM 'array' THEN
        RETURN NULL;
    END IF;

    IF jsonb_array_length(p_benefits) = 0 THEN
        RETURN NULL;
    END IF;

    FOR v_benefit IN
        SELECT value
        FROM jsonb_array_elements(p_benefits)
    LOOP
        IF jsonb_typeof(v_benefit)
            IS DISTINCT FROM 'object' THEN
            RETURN NULL;
        END IF;

        IF jsonb_typeof(v_benefit->'type')
            IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_benefit->'unit')
            IS DISTINCT FROM 'string'
        OR jsonb_typeof(v_benefit->'unit_type')
            IS DISTINCT FROM 'string' THEN
            RETURN NULL;
        END IF;

        v_type := v_benefit->>'type';
        v_unit := v_benefit->>'unit';
        v_unit_type := v_benefit->>'unit_type';

        IF NOT (
            (v_type = 'CREDITS'
             AND v_unit = 'HTG'
             AND v_unit_type = 'CURRENCY')
            OR
            (v_type = 'TALKTIME'
             AND v_unit = 'MINUTES'
             AND v_unit_type = 'TIME')
            OR
            (v_type = 'DATA'
             AND v_unit = 'GB'
             AND v_unit_type = 'DATA')
        ) THEN
            RETURN NULL;
        END IF;

        v_amount := v_benefit->'amount';

        IF jsonb_typeof(v_amount)
            IS DISTINCT FROM 'object' THEN
            RETURN NULL;
        END IF;

        FOREACH v_key IN ARRAY ARRAY[
            'base',
            'promotion_bonus',
            'total_excluding_tax',
            'total_including_tax'
        ]
        LOOP
            IF jsonb_typeof(v_amount->v_key)
                IS DISTINCT FROM 'number' THEN
                RETURN NULL;
            END IF;

            v_value := (v_amount->>v_key)::numeric;

            IF v_value < 0 AND NOT (
                v_type = 'TALKTIME'
                AND v_value = -1
            ) THEN
                RETURN NULL;
            END IF;
        END LOOP;

        v_result := v_result || jsonb_build_array(
            jsonb_build_object(
                'type', v_type,
                'unit', v_unit,
                'unit_type', v_unit_type,
                'amount', jsonb_build_object(
                    'base',
                        v_amount->'base',
                    'promotion_bonus',
                        v_amount->'promotion_bonus',
                    'total_excluding_tax',
                        v_amount->'total_excluding_tax',
                    'total_including_tax',
                        v_amount->'total_including_tax'
                )
            )
        );

    END LOOP;

    RETURN v_result;
END;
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
        'v_catalog :=',
        'IF v_item->''recipient_benefits'' IS NULL
            OR v_item->''recipient_benefits'' = ''null''::jsonb
            OR v_item->''recipient_benefits'' = ''[]''::jsonb
        THEN
            CONTINUE;
        END IF;

        v_catalog :='
    );

    IF v_updated = v_definition THEN
        RAISE EXCEPTION
            'CATALOG_BENEFIT_VALIDATION_PATCH_FAILED';
    END IF;

    EXECUTE v_updated;
END;
$$;

COMMIT;
