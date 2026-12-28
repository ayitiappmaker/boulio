BEGIN;

ALTER TABLE public.commercial_owner_pricing_audit
    DROP CONSTRAINT commercial_owner_pricing_audit_action_check,
    ADD CONSTRAINT commercial_owner_pricing_audit_action_check
        CHECK (action IN (
            'markup_set',
            'override_removed',
            'fixed_price_set',
            'agent_wholesale_set',
            'agent_wholesale_removed',
            'agent_retail_set',
            'agent_retail_removed'
        ));

CREATE FUNCTION public.commercial_set_agent_retail_price(
    p_account_id uuid,
    p_agent_id uuid,
    p_product_id uuid,
    p_value numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_method text;
    v_rule_id uuid;
    v_cost numeric;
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

    IF p_value IS NULL
       OR p_value::text IN ('NaN', 'Infinity', '-Infinity')
       OR p_value < 0
       OR p_value > 99999999.9999 THEN
        RAISE EXCEPTION 'INVALID_PRICING_VALUE';
    END IF;

    IF p_product_id IS NULL THEN
        v_method := 'percentage_markup';

        IF p_value <> round(p_value, 4) THEN
            RAISE EXCEPTION 'INVALID_MARKUP';
        END IF;
    ELSE
        v_method := 'fixed_price';

        IF p_value <= 0
           OR p_value > 99999999.99
           OR p_value <> round(p_value, 2) THEN
            RAISE EXCEPTION 'INVALID_FIXED_PRICE';
        END IF;
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        v_environment := 'production';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND account_type = 'operator'
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_agent_id IS NOT NULL THEN
        PERFORM 1
        FROM public.commercial_agents
        WHERE id = p_agent_id
          AND operator_account_id = p_account_id
          AND status = 'active'
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE';
        END IF;
    END IF;

    IF p_product_id IS NOT NULL THEN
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

        IF p_agent_id IS NOT NULL THEN
            v_cost :=
                public.commercial_calculate_agent_wholesale_price(
                    p_account_id,
                    p_agent_id,
                    p_product_id,
                    v_environment
                );
        ELSE
            v_cost :=
                public.commercial_calculate_account_price(
                    p_account_id,
                    p_product_id,
                    v_environment,
                    'agent_purchase'
                );

            SELECT GREATEST(
                v_cost,
                MAX(
                    public.commercial_calculate_agent_wholesale_price(
                        p_account_id,
                        ag.id,
                        p_product_id,
                        v_environment
                    )
                )
            )
            INTO v_cost
            FROM public.commercial_agents ag
            JOIN public.commercial_memberships m
              ON m.id = ag.membership_id
             AND m.account_id = ag.operator_account_id
            WHERE ag.operator_account_id = p_account_id
              AND ag.status = 'active'
              AND m.role = 'agent'
              AND m.status = 'active';
        END IF;

        IF v_cost IS NULL OR v_cost <= 0 THEN
            RAISE EXCEPTION 'WHOLESALE_PRICING_UNAVAILABLE';
        END IF;

        IF p_value < v_cost THEN
            RAISE EXCEPTION 'PRICE_BELOW_COST';
        END IF;
    END IF;

    SELECT r.id, to_jsonb(r)
    INTO v_rule_id, v_previous
    FROM public.commercial_account_pricing_rules r
    WHERE account_id = p_account_id
      AND supplier_environment = v_environment
      AND pricing_scope = 'agent_customer_sale'
      AND agent_id IS NOT DISTINCT FROM p_agent_id
      AND supplier_product_id IS NOT DISTINCT FROM p_product_id
      AND active
    FOR UPDATE;

    IF v_rule_id IS NULL THEN
        INSERT INTO public.commercial_account_pricing_rules (
            account_id,
            agent_id,
            supplier_environment,
            supplier_product_id,
            pricing_scope,
            pricing_method,
            pricing_value,
            active
        ) VALUES (
            p_account_id,
            p_agent_id,
            v_environment,
            p_product_id,
            'agent_customer_sale',
            v_method,
            p_value,
            true
        )
        RETURNING id INTO v_rule_id;
    ELSE
        UPDATE public.commercial_account_pricing_rules
        SET pricing_method = v_method,
            pricing_value = p_value,
            updated_at = now()
        WHERE id = v_rule_id;
    END IF;

    SELECT to_jsonb(r)
    INTO v_result
    FROM public.commercial_account_pricing_rules r
    WHERE id = v_rule_id;

    INSERT INTO public.commercial_owner_pricing_audit (
        account_id,
        actor_user_id,
        pricing_rule_id,
        action,
        previous_rule,
        current_rule
    ) VALUES (
        p_account_id,
        auth.uid(),
        v_rule_id,
        'agent_retail_set',
        v_previous,
        v_result
    );

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_set_agent_retail_price(
        uuid, uuid, uuid, numeric
    )
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_set_agent_retail_price(
        uuid, uuid, uuid, numeric
    )
    TO authenticated;


CREATE FUNCTION public.commercial_remove_agent_retail_override(
    p_account_id uuid,
    p_agent_id uuid,
    p_product_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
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

    IF p_agent_id IS NULL AND p_product_id IS NULL THEN
        RAISE EXCEPTION 'DEFAULT_PRICING_REQUIRED';
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        v_environment := 'production';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND account_type = 'operator'
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_agent_id IS NOT NULL THEN
        PERFORM 1
        FROM public.commercial_agents
        WHERE id = p_agent_id
          AND operator_account_id = p_account_id
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE';
        END IF;
    END IF;

    SELECT r.id, to_jsonb(r)
    INTO v_rule_id, v_previous
    FROM public.commercial_account_pricing_rules r
    WHERE account_id = p_account_id
      AND supplier_environment = v_environment
      AND pricing_scope = 'agent_customer_sale'
      AND agent_id IS NOT DISTINCT FROM p_agent_id
      AND supplier_product_id IS NOT DISTINCT FROM p_product_id
      AND active
    FOR UPDATE;

    IF v_rule_id IS NULL THEN
        RETURN jsonb_build_object(
            'removed', false,
            'account_id', p_account_id,
            'agent_id', p_agent_id,
            'supplier_product_id', p_product_id
        );
    END IF;

    UPDATE public.commercial_account_pricing_rules r
    SET active = false,
        updated_at = now()
    WHERE id = v_rule_id
    RETURNING to_jsonb(r) INTO v_result;

    INSERT INTO public.commercial_owner_pricing_audit (
        account_id,
        actor_user_id,
        pricing_rule_id,
        action,
        previous_rule,
        current_rule
    ) VALUES (
        p_account_id,
        auth.uid(),
        v_rule_id,
        'agent_retail_removed',
        v_previous,
        v_result
    );

    RETURN v_result || jsonb_build_object('removed', true);
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_remove_agent_retail_override(
        uuid, uuid, uuid
    )
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_remove_agent_retail_override(
        uuid, uuid, uuid
    )
    TO authenticated;


CREATE FUNCTION public.commercial_get_agent_retail_pricing(
    p_account_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_rules jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_accounts
        WHERE id = p_account_id
          AND account_type = 'operator'
          AND status = 'active'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        v_environment := 'production';
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', r.id,
                'agent_id', r.agent_id,
                'supplier_product_id', r.supplier_product_id,
                'pricing_method', r.pricing_method,
                'pricing_value', r.pricing_value,
                'updated_at', r.updated_at
            )
            ORDER BY
                r.agent_id NULLS FIRST,
                r.supplier_product_id NULLS FIRST,
                r.id
        ),
        '[]'::jsonb
    )
    INTO v_rules
    FROM public.commercial_account_pricing_rules r
    WHERE r.account_id = p_account_id
      AND r.supplier_environment = v_environment
      AND r.pricing_scope = 'agent_customer_sale'
      AND r.active;

    RETURN jsonb_build_object(
        'account_id', p_account_id,
        'supplier_environment', v_environment,
        'currency', 'USD',
        'rules', v_rules
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_agent_retail_pricing(uuid)
    FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_agent_retail_pricing(uuid)
    TO authenticated;

COMMIT;
