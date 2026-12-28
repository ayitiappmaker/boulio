BEGIN;

ALTER TABLE public.commercial_account_pricing_rules
    ADD COLUMN agent_id uuid,

    ADD CONSTRAINT commercial_pricing_agent_owner_fk
        FOREIGN KEY (account_id, agent_id)
        REFERENCES public.commercial_agents(operator_account_id, id)
        ON DELETE RESTRICT,

    ADD CONSTRAINT commercial_pricing_agent_scope_check
        CHECK (
            agent_id IS NULL
            OR pricing_scope = 'agent_purchase'
        );

DROP INDEX public.commercial_account_default_pricing_idx;

DROP INDEX public.commercial_account_product_pricing_idx;

CREATE UNIQUE INDEX commercial_account_default_pricing_idx
    ON public.commercial_account_pricing_rules (
        account_id,
        supplier_environment,
        pricing_scope
    )
    WHERE supplier_product_id IS NULL
      AND agent_id IS NULL
      AND active;

CREATE UNIQUE INDEX commercial_account_product_pricing_idx
    ON public.commercial_account_pricing_rules (
        account_id,
        supplier_environment,
        pricing_scope,
        supplier_product_id
    )
    WHERE supplier_product_id IS NOT NULL
      AND agent_id IS NULL
      AND active;

CREATE UNIQUE INDEX commercial_agent_default_pricing_idx
    ON public.commercial_account_pricing_rules (
        account_id,
        supplier_environment,
        pricing_scope,
        agent_id
    )
    WHERE supplier_product_id IS NULL
      AND agent_id IS NOT NULL
      AND active;

CREATE UNIQUE INDEX commercial_agent_product_pricing_idx
    ON public.commercial_account_pricing_rules (
        account_id,
        supplier_environment,
        pricing_scope,
        agent_id,
        supplier_product_id
    )
    WHERE supplier_product_id IS NOT NULL
      AND agent_id IS NOT NULL
      AND active;

CREATE OR REPLACE FUNCTION public.commercial_calculate_account_price(
    p_account_id uuid,
    p_product_id uuid,
    p_environment text,
    p_scope text
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_account_type text;
    v_base_price numeric;
    v_method text;
    v_value numeric;
    v_price numeric;
BEGIN
    IF p_scope IS NULL OR p_scope NOT IN (
        'customer_sale',
        'agent_purchase',
        'agent_customer_sale'
    ) THEN
        RAISE EXCEPTION 'INVALID_PRICING_SCOPE';
    END IF;

    SELECT account_type
    INTO v_account_type
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCOUNT_UNAVAILABLE';
    END IF;

    IF v_account_type NOT IN ('retailer', 'operator') THEN
        RAISE EXCEPTION 'INVALID_ACCOUNT_TYPE';
    END IF;

    IF v_account_type = 'retailer'
       AND p_scope <> 'customer_sale' THEN
        RAISE EXCEPTION 'PRICING_SCOPE_NOT_ALLOWED';
    END IF;

    IF p_scope = 'agent_customer_sale' THEN
        v_base_price :=
            public.commercial_calculate_account_price(
                p_account_id,
                p_product_id,
                p_environment,
                'agent_purchase'
            );
    ELSE
        v_base_price :=
            public.commercial_calculate_wholesale_price(
                p_product_id,
                p_environment
            );
    END IF;

    SELECT pricing_method, pricing_value
    INTO v_method, v_value
    FROM public.commercial_account_pricing_rules
    WHERE account_id = p_account_id
      AND supplier_environment = p_environment
      AND pricing_scope = p_scope
      AND agent_id IS NULL
      AND active = true
      AND (
          supplier_product_id = p_product_id
          OR supplier_product_id IS NULL
      )
    ORDER BY
        (supplier_product_id IS NOT NULL) DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'ACCOUNT_PRICING_UNAVAILABLE';
    END IF;

    IF v_value < 0 OR v_value::text IN (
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

    IF v_price <= 0 OR v_price < v_base_price THEN
        RAISE EXCEPTION 'INVALID_ACCOUNT_SELLING_PRICE';
    END IF;

    RETURN v_price;
END;
$$;


CREATE FUNCTION public.commercial_calculate_agent_wholesale_price(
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
    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_agents ag
        JOIN public.commercial_accounts ac
          ON ac.id = ag.operator_account_id
        JOIN public.commercial_memberships m
          ON m.id = ag.membership_id
         AND m.account_id = ac.id
        WHERE ag.id = p_agent_id
          AND ag.operator_account_id = p_account_id
          AND ag.status = 'active'
          AND ac.account_type = 'operator'
          AND ac.status = 'active'
          AND m.role = 'agent'
          AND m.status = 'active'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE';
    END IF;

    v_base_price :=
        public.commercial_calculate_wholesale_price(
            p_product_id,
            p_environment
        );

    SELECT pricing_method, pricing_value
    INTO v_method, v_value
    FROM public.commercial_account_pricing_rules
    WHERE account_id = p_account_id
      AND supplier_environment = p_environment
      AND pricing_scope = 'agent_purchase'
      AND active = true
      AND (agent_id = p_agent_id OR agent_id IS NULL)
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

    IF v_value < 0 OR v_value::text IN (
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
    public.commercial_calculate_agent_wholesale_price(
        uuid, uuid, uuid, text
    )
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_calculate_agent_wholesale_price(
        uuid, uuid, uuid, text
    )
    TO service_role;

COMMIT;
