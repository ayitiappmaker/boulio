BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_get_catalog(
    p_account_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_role text;
    v_agent_id uuid;
    v_agent_wallet_id uuid;
    v_boulio_wholesale numeric;
    v_account_type text;
    v_environment text;
    v_show_operator_profit boolean := false;
    v_product record;
    v_purchase numeric;
    v_selling numeric;
    v_profit numeric;
    v_margin numeric;
    v_operator_profit numeric;
    v_item jsonb;
    v_catalog jsonb := '[]'::jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF NOT public.commercial_has_access(
        p_account_id, false
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    SELECT m.role, a.account_type
    INTO STRICT v_role, v_account_type
    FROM public.commercial_memberships m
    JOIN public.commercial_accounts a
      ON a.id = m.account_id
    WHERE m.account_id = p_account_id
      AND m.user_id = auth.uid()
      AND m.status = 'active'
      AND a.status = 'active';

    IF v_role NOT IN ('owner', 'agent') THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF v_role = 'agent'
       AND v_account_type <> 'operator' THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        IF NOT public.commercial_production_capability_enabled(
            'catalog'
        ) THEN
            RAISE EXCEPTION 'COMMERCIAL_CATALOG_NOT_ENABLED';
        END IF;

        v_environment := 'production';
    END IF;

    IF v_role = 'agent' THEN
        v_agent_wallet_id :=
            public.commercial_resolve_agent_wallet(p_account_id);

        SELECT agent_id
        INTO STRICT v_agent_id
        FROM public.commercial_wallets
        WHERE id = v_agent_wallet_id;

        SELECT COALESCE(
            (
                SELECT show_operator_profit_to_agents
                FROM public.commercial_operator_pricing_settings
                WHERE account_id = p_account_id
            ),
            false
        )
        INTO v_show_operator_profit;
    END IF;

    FOR v_product IN
        SELECT
            id,
            carrier,
            product_type,
            product_name,
            recipient_benefits
        FROM public.commercial_supplier_products
        WHERE supplier_environment = v_environment
          AND country_code = 'HTI'
          AND active = true
          AND (
              v_environment = 'preproduction'
              OR verified_at IS NOT NULL
          )
        ORDER BY carrier, product_type, id
    LOOP
        BEGIN
            IF v_role = 'agent' THEN
                v_boulio_wholesale :=
                    public.commercial_calculate_wholesale_price(
                        v_product.id,
                        v_environment
                    );

                v_purchase :=
                    public.commercial_calculate_agent_wholesale_price(
                        p_account_id,
                        v_agent_id,
                        v_product.id,
                        v_environment
                    );

                v_selling :=
                    public.commercial_calculate_agent_retail_price(
                        p_account_id,
                        v_agent_id,
                        v_product.id,
                        v_environment
                    );
            ELSE
            v_purchase :=
                public.commercial_calculate_wholesale_price(
                    v_product.id,
                    v_environment
                );

            v_selling :=
                public.commercial_calculate_account_price(
                    p_account_id,
                    v_product.id,
                    v_environment,
                    'customer_sale'
                );

            END IF;

            v_profit := round(
                v_selling - v_purchase, 2
            );

            v_margin := round(
                v_profit / v_selling * 100, 2
            );

            v_item := jsonb_build_object(
                'product_id', v_product.id,
                'carrier', v_product.carrier,
                'product_type', v_product.product_type,
                'product_name', v_product.product_name,
                'recipient_benefits', v_product.recipient_benefits,
                'purchase_price_usd',
                v_purchase,
                'selling_price_usd', v_selling,
                'gross_profit_usd',
                v_profit,
                'gross_margin_percent',
                v_margin
            );

            IF v_role = 'agent'
               AND v_show_operator_profit THEN

                v_operator_profit :=
                    round(v_purchase - v_boulio_wholesale, 2);

                v_item := v_item || jsonb_build_object(
                    'operator_gross_profit_usd',
                    v_operator_profit
                );
            END IF;

            v_catalog :=
                v_catalog || jsonb_build_array(v_item);

        EXCEPTION WHEN raise_exception THEN
            IF SQLERRM NOT IN (
                'WHOLESALE_PRICING_UNAVAILABLE',
                'ACCOUNT_PRICING_UNAVAILABLE',
                'INVALID_WHOLESALE_PRICE',
                'INVALID_ACCOUNT_SELLING_PRICE'
            ) THEN
                RAISE;
            END IF;

            -- Products without valid pricing are unavailable.
        END;
    END LOOP;

    RETURN jsonb_build_object(
        'account_id', p_account_id,
        'membership_role', v_role,
        'currency', 'USD',
        'products', v_catalog
    );
END;
$$;

COMMIT;
