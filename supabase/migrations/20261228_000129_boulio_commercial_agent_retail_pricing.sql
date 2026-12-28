BEGIN;

ALTER TABLE public.commercial_account_pricing_rules
    DROP CONSTRAINT commercial_pricing_agent_scope_check,
    ADD CONSTRAINT commercial_pricing_agent_scope_check
        CHECK (
            agent_id IS NULL
            OR pricing_scope IN (
                'agent_purchase',
                'agent_customer_sale'
            )
        );

CREATE FUNCTION public.commercial_calculate_agent_retail_price(
    p_account_id uuid,
    p_agent_id uuid,
    p_product_id uuid,
    p_environment text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_base_price numeric;
    v_method text;
    v_value numeric;
    v_price numeric;
BEGIN
    v_base_price :=
        public.commercial_calculate_agent_wholesale_price(
            p_account_id,
            p_agent_id,
            p_product_id,
            p_environment
        );

    SELECT pricing_method, pricing_value
    INTO v_method, v_value
    FROM public.commercial_account_pricing_rules
    WHERE account_id = p_account_id
      AND (agent_id = p_agent_id OR agent_id IS NULL)
      AND supplier_environment = p_environment
      AND pricing_scope = 'agent_customer_sale'
      AND active = true
      AND (
          supplier_product_id = p_product_id
          OR supplier_product_id IS NULL
      )
    ORDER BY
        (agent_id IS NOT NULL) DESC,
        (supplier_product_id IS NOT NULL) DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'ACCOUNT_PRICING_UNAVAILABLE';
    END IF;

    IF v_value IS NULL
       OR v_value < 0
       OR v_value::text IN (
           'NaN', 'Infinity', '-Infinity'
       ) THEN
        RAISE EXCEPTION 'INVALID_PRICING_VALUE';
    END IF;

    CASE v_method
        WHEN 'percentage_markup' THEN
            v_price := v_base_price * (1 + v_value / 100);
        WHEN 'fixed_markup' THEN
            v_price := v_base_price + v_value;
        WHEN 'fixed_price' THEN
            v_price := v_value;
        ELSE
            RAISE EXCEPTION 'INVALID_PRICING_METHOD';
    END CASE;

    v_price := round(v_price, 2);

    IF v_price IS NULL
       OR v_price <= 0
       OR v_price < v_base_price THEN
        RAISE EXCEPTION 'INVALID_ACCOUNT_SELLING_PRICE';
    END IF;

    RETURN v_price;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_calculate_agent_retail_price(
        uuid, uuid, uuid, text
    )
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_calculate_agent_retail_price(
        uuid, uuid, uuid, text
    )
    TO service_role;

COMMIT;
