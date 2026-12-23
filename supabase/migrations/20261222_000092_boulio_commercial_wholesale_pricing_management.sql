BEGIN;

CREATE FUNCTION public.commercial_admin_set_wholesale_markup(
    p_admin_user_id uuid,
    p_environment text,
    p_product_id uuid,
    p_markup numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_rule_id uuid;
    v_previous jsonb;
    v_current jsonb;
BEGIN
    IF p_admin_user_id IS NULL THEN
        RAISE EXCEPTION 'ADMIN_ACTOR_REQUIRED';
    END IF;

    IF p_environment IS NULL
       OR p_environment NOT IN ('preproduction', 'production')
    THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_ENVIRONMENT';
    END IF;

    IF p_markup IS NULL
       OR p_markup::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_markup < 0
       OR p_markup > 99999999.9999
       OR p_markup <> round(p_markup, 4)
    THEN
        RAISE EXCEPTION 'INVALID_MARKUP';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_wholesale_pricing:' || p_environment,
            0
        )
    );

    IF p_product_id IS NOT NULL THEN
        PERFORM 1
        FROM public.commercial_supplier_products
        WHERE id = p_product_id
          AND supplier_environment = p_environment;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'INVALID_SUPPLIER_PRODUCT';
        END IF;
    END IF;

    SELECT id, to_jsonb(r)
    INTO v_rule_id, v_previous
    FROM public.commercial_wholesale_pricing_rules r
    WHERE supplier_environment = p_environment
      AND supplier_product_id IS NOT DISTINCT FROM p_product_id
      AND active
    FOR UPDATE;

    IF v_rule_id IS NULL THEN
        INSERT INTO public.commercial_wholesale_pricing_rules (
            supplier_environment,
            supplier_product_id,
            pricing_method,
            pricing_value,
            active
        )
        VALUES (
            p_environment,
            p_product_id,
            'percentage_markup',
            p_markup,
            true
        )
        RETURNING id INTO v_rule_id;
    ELSE
        UPDATE public.commercial_wholesale_pricing_rules
        SET pricing_method = 'percentage_markup',
            pricing_value = p_markup,
            updated_at = now()
        WHERE id = v_rule_id;
    END IF;

    SELECT to_jsonb(r)
    INTO v_current
    FROM public.commercial_wholesale_pricing_rules r
    WHERE id = v_rule_id;

    INSERT INTO public.fulfillment_action_logs (
        admin_user_id,
        action,
        target_type,
        target_id,
        ok,
        response_code,
        safe_response
    )
    VALUES (
        p_admin_user_id,
        'commercial_wholesale_markup_set',
        'commercial_wholesale_pricing_rule',
        v_rule_id,
        true,
        'PRICING_UPDATED',
        jsonb_build_object(
            'previous', v_previous,
            'current', v_current
        )
    );

    RETURN v_current;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_admin_set_wholesale_markup(
        uuid, text, uuid, numeric
    )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_admin_set_wholesale_markup(
        uuid, text, uuid, numeric
    )
TO service_role;

COMMIT;
