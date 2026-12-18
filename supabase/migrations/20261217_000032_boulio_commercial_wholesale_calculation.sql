BEGIN;

CREATE FUNCTION public.commercial_calculate_wholesale_price(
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
    v_cost numeric;
    v_method text;
    v_value numeric;
    v_price numeric;
BEGIN
    IF p_environment IS NULL OR
       p_environment NOT IN ('preproduction', 'production')
    THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_ENVIRONMENT';
    END IF;

    SELECT
        supplier_cost_usd + supplier_fee_usd
    INTO v_cost
    FROM public.commercial_supplier_products
    WHERE id = p_product_id
      AND supplier_environment = p_environment
      AND active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'SUPPLIER_PRODUCT_UNAVAILABLE';
    END IF;

    IF v_cost <= 0 OR v_cost::text IN (
        'NaN', 'Infinity', '-Infinity'
    ) THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_COST';
    END IF;

    SELECT pricing_method, pricing_value
    INTO v_method, v_value
    FROM public.commercial_wholesale_pricing_rules
    WHERE supplier_environment = p_environment
      AND active = true
      AND (
          supplier_product_id = p_product_id
          OR supplier_product_id IS NULL
      )
    ORDER BY
        (supplier_product_id IS NOT NULL) DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'WHOLESALE_PRICING_UNAVAILABLE';
    END IF;

    IF v_value::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'INVALID_PRICING_VALUE';
    END IF;

    CASE v_method
        WHEN 'percentage_markup' THEN
            v_price := v_cost * (1 + v_value / 100);

        WHEN 'fixed_markup' THEN
            v_price := v_cost + v_value;

        WHEN 'fixed_price' THEN
            v_price := v_value;

        ELSE
            RAISE EXCEPTION 'INVALID_PRICING_METHOD';
    END CASE;

    v_price := round(v_price, 2);

    IF v_price <= 0 OR v_price < v_cost THEN
        RAISE EXCEPTION 'INVALID_WHOLESALE_PRICE';
    END IF;

    RETURN v_price;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_calculate_wholesale_price(uuid, text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_calculate_wholesale_price(uuid, text)
    TO service_role;

COMMENT ON FUNCTION
    public.commercial_calculate_wholesale_price(uuid, text)
IS
    'Server-only wholesale calculation using supplier cost, fees,
    product overrides, environment defaults and USD rounding.';

COMMIT;
