BEGIN;

CREATE FUNCTION public.commercial_apply_ranged_markup(
    p_base_cents bigint,
    p_method text,
    p_value numeric
)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_price numeric;
BEGIN
    IF p_base_cents IS NULL
        OR p_base_cents <= 0
        OR p_value IS NULL
        OR p_value < 0
        OR p_value::text IN ('NaN', 'Infinity', '-Infinity')
    THEN
        RAISE EXCEPTION 'INVALID_RANGED_PRICING_VALUE';
    END IF;

    CASE p_method
        WHEN 'percentage_markup' THEN
            v_price := p_base_cents::numeric
                * (1 + p_value / 100);

        WHEN 'fixed_markup' THEN
            v_price := p_base_cents::numeric
                + p_value * 100;

        ELSE
            RAISE EXCEPTION 'UNSUPPORTED_RANGED_PRICING_METHOD';
    END CASE;

    v_price := round(v_price, 0);

    IF v_price < p_base_cents
        OR v_price > 9007199254740991
    THEN
        RAISE EXCEPTION 'INVALID_RANGED_SELLING_PRICE';
    END IF;

    RETURN v_price::bigint;
END;
$$;


CREATE FUNCTION public.commercial_calculate_ranged_quote_prices(
    p_account_id uuid,
    p_agent_id uuid,
    p_ranged_product_id uuid,
    p_environment text,
    p_supplier_cost_cents bigint,
    p_supplier_fee_cents bigint
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_product public.commercial_supplier_ranged_products%ROWTYPE;
    v_account_type text;
    v_method text;
    v_value numeric;
    v_scope text;
    v_total_cost numeric;
    v_wholesale bigint;
    v_purchase bigint;
    v_selling bigint;
    v_base bigint;
BEGIN
    IF p_environment IS NULL
        OR p_environment NOT IN ('production', 'preproduction')
    THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_ENVIRONMENT';
    END IF;

    SELECT *
    INTO v_product
    FROM public.commercial_supplier_ranged_products
    WHERE id = p_ranged_product_id
        AND supplier_environment = p_environment
        AND verified_at IS NOT NULL;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RANGED_PRODUCT_UNAVAILABLE';
    END IF;

    IF p_supplier_cost_cents IS NULL
        OR p_supplier_cost_cents <= 0
        OR p_supplier_fee_cents IS NULL
        OR p_supplier_fee_cents < 0
    THEN
        RAISE EXCEPTION 'INVALID_RANGED_SUPPLIER_COST';
    END IF;

    IF p_supplier_cost_cents::numeric / 100
            NOT BETWEEN v_product.wholesale_min_usd
                AND v_product.wholesale_max_usd
        OR p_supplier_fee_cents::numeric / 100
            <> v_product.supplier_fee_usd
    THEN
        RAISE EXCEPTION 'RANGED_SUPPLIER_PRICE_OUTSIDE_CATALOG';
    END IF;

    v_total_cost := p_supplier_cost_cents::numeric
        + p_supplier_fee_cents::numeric;

    IF v_total_cost > 9007199254740991 THEN
        RAISE EXCEPTION 'INVALID_RANGED_SUPPLIER_COST';
    END IF;

    SELECT account_type
    INTO v_account_type
    FROM public.commercial_accounts
    WHERE id = p_account_id
        AND status = 'active';

    IF NOT FOUND
        OR v_account_type NOT IN ('retailer', 'operator')
    THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCOUNT_UNAVAILABLE';
    END IF;

    IF p_agent_id IS NOT NULL AND NOT EXISTS (
        SELECT 1
        FROM public.commercial_agents ag
        JOIN public.commercial_memberships m
            ON m.id = ag.membership_id
            AND m.account_id = ag.operator_account_id
        WHERE ag.id = p_agent_id
            AND ag.operator_account_id = p_account_id
            AND ag.status = 'active'
            AND m.role = 'agent'
            AND m.status = 'active'
            AND v_account_type = 'operator'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE';
    END IF;

    SELECT pricing_method, pricing_value
    INTO v_method, v_value
    FROM public.commercial_wholesale_pricing_rules
    WHERE supplier_environment = p_environment
        AND supplier_product_id IS NULL
        AND active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'WHOLESALE_PRICING_UNAVAILABLE';
    END IF;

    v_wholesale := public.commercial_apply_ranged_markup(
        v_total_cost::bigint,
        v_method,
        v_value
    );

    v_purchase := v_wholesale;
    v_base := v_wholesale;

    FOREACH v_scope IN ARRAY (
        CASE
            WHEN p_agent_id IS NULL
                THEN ARRAY['customer_sale']
            ELSE ARRAY['agent_purchase', 'agent_customer_sale']
        END
    )
    LOOP
        SELECT pricing_method, pricing_value
        INTO v_method, v_value
        FROM public.commercial_account_pricing_rules
        WHERE account_id = p_account_id
            AND supplier_environment = p_environment
            AND supplier_product_id IS NULL
            AND pricing_scope = v_scope
            AND active = true
            AND (
                agent_id IS NULL
                OR agent_id = p_agent_id
            )
        ORDER BY (agent_id IS NOT NULL) DESC
        LIMIT 1;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'RANGED_ACCOUNT_PRICING_UNAVAILABLE: %', v_scope;
        END IF;

        v_base := public.commercial_apply_ranged_markup(
            v_base,
            v_method,
            v_value
        );

        IF v_scope = 'agent_purchase' THEN
            v_purchase := v_base;
        ELSE
            v_selling := v_base;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'currency', 'USD',
        'supplier_cost_cents', p_supplier_cost_cents,
        'supplier_fee_cents', p_supplier_fee_cents,
        'boulio_wholesale_cents', v_wholesale,
        'purchase_cents', v_purchase,
        'selling_cents', v_selling,
        'boulio_profit_cents', v_wholesale - v_total_cost,
        'operator_profit_cents', v_purchase - v_wholesale,
        'seller_profit_cents', v_selling - v_purchase
    );
END;
$$;


REVOKE ALL ON FUNCTION
    public.commercial_apply_ranged_markup(bigint, text, numeric)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_apply_ranged_markup(bigint, text, numeric)
TO service_role;

REVOKE ALL ON FUNCTION
    public.commercial_calculate_ranged_quote_prices(
        uuid, uuid, uuid, text, bigint, bigint
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_calculate_ranged_quote_prices(
        uuid, uuid, uuid, text, bigint, bigint
    )
TO service_role;

COMMIT;
