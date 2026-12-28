BEGIN;

ALTER TABLE public.commercial_owner_pricing_audit
    DROP CONSTRAINT commercial_owner_pricing_audit_action_check,
    ADD CONSTRAINT commercial_owner_pricing_audit_action_check
        CHECK (action IN (
            'markup_set',
            'override_removed',
            'fixed_price_set'
        ));

CREATE FUNCTION public.commercial_set_owner_fixed_price(
    p_account_id uuid,
    p_product_id uuid,
    p_price numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_environment text;
    v_purchase numeric;
    v_rule_id uuid;
    v_previous jsonb;
    v_result jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_PRODUCT';
    END IF;

    IF p_price IS NULL
        OR p_price::text IN (
            'NaN', 'Infinity', '-Infinity'
        )
        OR p_price <= 0
        OR p_price > 99999999.99
        OR p_price <> round(p_price, 2)
    THEN
        RAISE EXCEPTION 'INVALID_FIXED_PRICE';
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        v_environment := 'production';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
      AND account_type IN ('retailer', 'operator')
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    PERFORM 1
    FROM public.commercial_supplier_products
    WHERE id = p_product_id
      AND supplier = 'dtone'
      AND supplier_environment = v_environment
      AND country_code = 'HTI'
      AND active
      AND (
          v_environment = 'preproduction'
          OR (
              verified_at IS NOT NULL
              AND verification_reference IS NOT NULL
          )
      )
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_PRODUCT';
    END IF;

    v_purchase :=
        public.commercial_calculate_wholesale_price(
            p_product_id,
            v_environment
        );

    IF v_purchase IS NULL OR v_purchase <= 0 THEN
        RAISE EXCEPTION 'WHOLESALE_PRICING_UNAVAILABLE';
    END IF;

    IF p_price < v_purchase THEN
        RAISE EXCEPTION 'PRICE_BELOW_COST';
    END IF;

    SELECT r.id, to_jsonb(r)
    INTO v_rule_id, v_previous
    FROM public.commercial_account_pricing_rules r
    WHERE r.account_id = p_account_id
      AND r.supplier_environment = v_environment
      AND r.pricing_scope = 'customer_sale'
      AND r.supplier_product_id = p_product_id
      AND r.active
    FOR UPDATE;

    IF v_rule_id IS NULL THEN
        INSERT INTO public.commercial_account_pricing_rules (
            account_id,
            supplier_environment,
            supplier_product_id,
            pricing_scope,
            pricing_method,
            pricing_value,
            active
        )
        VALUES (
            p_account_id,
            v_environment,
            p_product_id,
            'customer_sale',
            'fixed_price',
            p_price,
            true
        )
        RETURNING id INTO v_rule_id;
    ELSE
        UPDATE public.commercial_account_pricing_rules
        SET pricing_method = 'fixed_price',
            pricing_value = p_price,
            updated_at = now()
        WHERE id = v_rule_id;
    END IF;

    SELECT jsonb_build_object(
        'id', r.id,
        'account_id', r.account_id,
        'supplier_environment', r.supplier_environment,
        'supplier_product_id', r.supplier_product_id,
        'pricing_scope', r.pricing_scope,
        'pricing_method', r.pricing_method,
        'pricing_value', r.pricing_value,
        'active', r.active
    )
    INTO v_result
    FROM public.commercial_account_pricing_rules r
    WHERE r.id = v_rule_id;

    INSERT INTO public.commercial_owner_pricing_audit (
        account_id,
        actor_user_id,
        pricing_rule_id,
        action,
        previous_rule,
        current_rule
    )
    VALUES (
        p_account_id,
        auth.uid(),
        v_rule_id,
        'fixed_price_set',
        v_previous,
        v_result
    );

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_set_owner_fixed_price(uuid, uuid, numeric)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_set_owner_fixed_price(uuid, uuid, numeric)
TO authenticated;

COMMIT;
