BEGIN;

CREATE FUNCTION public.commercial_admin_remove_wholesale_override(
    p_admin_user_id uuid,
    p_environment text,
    p_product_id uuid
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

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'PRODUCT_OVERRIDE_REQUIRED';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_wholesale_pricing:' || p_environment,
            0
        )
    );

    PERFORM 1
    FROM public.commercial_supplier_products
    WHERE id = p_product_id
      AND supplier_environment = p_environment;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_PRODUCT';
    END IF;

    SELECT id, to_jsonb(r)
    INTO v_rule_id, v_previous
    FROM public.commercial_wholesale_pricing_rules r
    WHERE supplier_environment = p_environment
      AND supplier_product_id = p_product_id
      AND active
    FOR UPDATE;

    IF v_rule_id IS NULL THEN
        RETURN jsonb_build_object('changed', false);
    END IF;

    PERFORM 1
    FROM public.commercial_wholesale_pricing_rules
    WHERE supplier_environment = p_environment
      AND supplier_product_id IS NULL
      AND active;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'DEFAULT_PRICING_REQUIRED';
    END IF;

    UPDATE public.commercial_wholesale_pricing_rules
    SET active = false,
        updated_at = now()
    WHERE id = v_rule_id;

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
        'commercial_wholesale_override_removed',
        'commercial_wholesale_pricing_rule',
        v_rule_id,
        true,
        'PRICING_OVERRIDE_REMOVED',
        jsonb_build_object(
            'previous', v_previous,
            'current', v_current
        )
    );

    RETURN jsonb_build_object(
        'changed', true,
        'rule', v_current
    );
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_admin_remove_wholesale_override(
        uuid, text, uuid
    )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_admin_remove_wholesale_override(
        uuid, text, uuid
    )
TO service_role;

COMMIT;
