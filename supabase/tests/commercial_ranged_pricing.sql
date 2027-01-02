BEGIN;

DO $test$
DECLARE
    v_owner uuid := gen_random_uuid();
    v_agent_user uuid := gen_random_uuid();
    v_account uuid := gen_random_uuid();
    v_membership uuid;
    v_agent uuid;
    v_product uuid;
    v_quote jsonb;
BEGIN
    -- Require the existing RA02 synthetic validation fixture.
    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_supplier_ranged_products
        WHERE supplier_environment = 'production'
            AND supplier_product_id = '42439'
            AND source_fetched_at = '2027-01-02T00:00:00+00:00'
            AND active = false
    ) THEN
        RAISE EXCEPTION 'Local RA02 validation fixture required';
    END IF;

    SELECT id INTO STRICT v_product
    FROM public.commercial_supplier_ranged_products
    WHERE supplier_environment = 'production'
        AND supplier_product_id = '42439';

    INSERT INTO auth.users(id)
    VALUES (v_owner), (v_agent_user);

    INSERT INTO public.commercial_accounts(
        id, account_type, business_name, contact_email, status
    ) VALUES (
        v_account, 'operator', 'Synthetic RA03 Operator',
        'ra03-owner@example.invalid', 'active'
    );

    INSERT INTO public.commercial_memberships(
        account_id, user_id, role, status, account_type
    ) VALUES (
        v_account, v_owner, 'owner', 'active', 'operator'
    );

    INSERT INTO public.commercial_memberships(
        account_id, user_id, role, status, account_type
    ) VALUES (
        v_account, v_agent_user, 'agent', 'pending', 'operator'
    ) RETURNING id INTO v_membership;

    INSERT INTO public.commercial_agents(
        operator_account_id, membership_id, display_name, status
    ) VALUES (
        v_account, v_membership, 'Synthetic RA03 Agent', 'pending'
    ) RETURNING id INTO v_agent;

    INSERT INTO public.commercial_wallets(
        account_id, wallet_type, available_cents
    ) VALUES (
        v_account, 'business', 0
    );

    PERFORM set_config(
        'request.jwt.claim.sub', v_owner::text, true
    );

    PERFORM public.commercial_set_agent_status(
        v_account, v_agent, 'active'
    );

    -- Temporary synthetic pricing rules; rolled back below.
    UPDATE public.commercial_wholesale_pricing_rules
    SET pricing_method = 'percentage_markup',
        pricing_value = 10
    WHERE supplier_environment = 'production'
        AND supplier_product_id IS NULL
        AND active = true;

    IF NOT FOUND THEN
        INSERT INTO public.commercial_wholesale_pricing_rules(
            supplier_environment, supplier_product_id,
            pricing_method, pricing_value, active
        ) VALUES (
            'production', NULL, 'percentage_markup', 10, true
        );
    END IF;

    INSERT INTO public.commercial_account_pricing_rules(
        account_id, supplier_environment, supplier_product_id,
        pricing_scope, pricing_method, pricing_value, active
    ) VALUES
        (
            v_account, 'production', NULL,
            'customer_sale', 'percentage_markup', 20, true
        ),
        (
            v_account, 'production', NULL,
            'agent_purchase', 'percentage_markup', 10, true
        );

    -- Direct merchant pricing.
    v_quote := public.commercial_calculate_ranged_quote_prices(
        v_account, NULL, v_product, 'production', 2500, 0
    );

    ASSERT (v_quote->>'boulio_wholesale_cents')::bigint = 2750;
    ASSERT (v_quote->>'purchase_cents')::bigint = 2750;
    ASSERT (v_quote->>'selling_cents')::bigint = 3300;
    ASSERT (v_quote->>'boulio_profit_cents')::bigint = 250;
    ASSERT (v_quote->>'seller_profit_cents')::bigint = 550;

    RAISE NOTICE 'PASS: Direct merchant pricing';

    -- Missing agent retail configuration.
    BEGIN
        PERFORM public.commercial_calculate_ranged_quote_prices(
            v_account, v_agent, v_product, 'production', 2500, 0
        );

        RAISE EXCEPTION 'TEST_FAILED';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <>
            'RANGED_ACCOUNT_PRICING_UNAVAILABLE: agent_customer_sale'
        THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Missing agent retail rule rejected';

    INSERT INTO public.commercial_account_pricing_rules(
        account_id, supplier_environment, supplier_product_id,
        pricing_scope, pricing_method, pricing_value, active
    ) VALUES (
        v_account, 'production', NULL,
        'agent_customer_sale', 'percentage_markup', 20, true
    );

    -- Complete three-party pricing.
    v_quote := public.commercial_calculate_ranged_quote_prices(
        v_account, v_agent, v_product, 'production', 2500, 0
    );

    ASSERT (v_quote->>'boulio_wholesale_cents')::bigint = 2750;
    ASSERT (v_quote->>'purchase_cents')::bigint = 3025;
    ASSERT (v_quote->>'selling_cents')::bigint = 3630;
    ASSERT (v_quote->>'boulio_profit_cents')::bigint = 250;
    ASSERT (v_quote->>'operator_profit_cents')::bigint = 275;
    ASSERT (v_quote->>'seller_profit_cents')::bigint = 605;

    RAISE NOTICE 'PASS: Three-party profit attribution';

    -- Agent-specific rule precedence.
    INSERT INTO public.commercial_account_pricing_rules(
        account_id, supplier_environment, supplier_product_id,
        agent_id, pricing_scope, pricing_method, pricing_value, active
    ) VALUES (
        v_account, 'production', NULL,
        v_agent, 'agent_customer_sale', 'fixed_markup', 0.50, true
    );

    v_quote := public.commercial_calculate_ranged_quote_prices(
        v_account, v_agent, v_product, 'production', 2500, 0
    );

    ASSERT (v_quote->>'selling_cents')::bigint = 3075;
    ASSERT (v_quote->>'seller_profit_cents')::bigint = 50;

    RAISE NOTICE 'PASS: Agent-specific pricing precedence';

    -- Reject supplier prices outside verified bounds.
    BEGIN
        PERFORM public.commercial_calculate_ranged_quote_prices(
            v_account, NULL, v_product, 'production', 6000, 0
        );

        RAISE EXCEPTION 'TEST_FAILED';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RANGED_SUPPLIER_PRICE_OUTSIDE_CATALOG'
        THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Supplier price bounds';

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE account_id = v_account
    );

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.commercial_supplier_ranged_products
        WHERE active = true
    );

    RAISE NOTICE 'PASS: No sales or product activation';
END;
$test$;

ROLLBACK;
