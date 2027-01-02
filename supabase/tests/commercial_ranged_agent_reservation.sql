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
    v_request uuid;
    v_auth uuid;
    v_reference uuid;
    v_agent_wallet uuid;
    v_transaction uuid;
    v_settlement uuid;
    v_result jsonb;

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
        v_account, 'business', 10000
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


    IF current_database() <> 'b2b_agent_wallet_validation' THEN
        RAISE EXCEPTION 'Isolated validation database required';
    END IF;

    UPDATE public.commercial_activation_controls
    SET catalog_enabled = true,
        sales_enabled = true,
        supplier_submission_enabled = true,
        live_funding_environment_configured = true,
        ranged_sales_enabled = true
    WHERE singleton;

    INSERT INTO public.commercial_account_pricing_rules(
        account_id, supplier_environment, supplier_product_id,
        pricing_scope, pricing_method, pricing_value, active
    ) VALUES (
        v_account, 'production', NULL,
        'agent_customer_sale', 'percentage_markup', 20, true
    );

    PERFORM set_config(
        'request.jwt.claim.sub', v_owner::text, true
    );

    PERFORM public.commercial_transfer_agent_credit(
        v_account, v_agent, gen_random_uuid(),
        'allocate', 8000
    );

    SELECT id INTO STRICT v_agent_wallet
    FROM public.commercial_wallets
    WHERE account_id = v_account
        AND agent_id = v_agent
        AND wallet_type = 'agent';

    RAISE NOTICE 'PASS: Agent wallet allocation';

    v_request := gen_random_uuid();

    PERFORM public.commercial_begin_ranged_authorization(
        v_agent_user, v_account, v_request, v_product,
        '+50900000000', 2500, 'production'
    );

    SELECT id, supplier_external_reference
    INTO STRICT v_auth, v_reference
    FROM public.commercial_ranged_authorizations
    WHERE account_id = v_account
        AND request_id = v_request;

    v_quote := public.commercial_record_ranged_authorization(
        v_auth, v_reference, 'production',
        '9000000000000000011',
        25, 3500, 2500, 0, now() + interval '30 minutes'
    );

    ASSERT (v_quote->>'agent_id')::uuid = v_agent;
    ASSERT (v_quote->>'boulio_wholesale_cents')::bigint = 2750;
    ASSERT (v_quote->>'purchase_cents')::bigint = 3025;
    ASSERT (v_quote->>'selling_cents')::bigint = 3630;

    RAISE NOTICE 'PASS: Agent quote pricing snapshot';

    BEGIN
        PERFORM public.commercial_prepare_ranged_confirmation(
            v_owner, v_auth, 3025, 3630, 3500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_SELLER_REQUIRED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Other seller cannot claim agent authorization';

    INSERT INTO public.commercial_operator_pricing_settings(
        account_id, show_operator_profit_to_agents
    ) VALUES (
        v_account, true
    )
    ON CONFLICT (account_id) DO UPDATE
    SET show_operator_profit_to_agents = true;

    BEGIN
        PERFORM public.commercial_prepare_ranged_confirmation(
            v_agent_user, v_auth, NULL, 3630, 3500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_PRICE_CHANGED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Visible purchase price requires acceptance';

    UPDATE public.commercial_operator_pricing_settings
    SET show_operator_profit_to_agents = false
    WHERE account_id = v_account;

    v_result := public.commercial_prepare_ranged_confirmation(
        v_agent_user, v_auth, NULL, 3630, 3500, 'production'
    );

    ASSERT (v_result->>'confirmation_claimed')::boolean = true;

    v_transaction := (v_result->>'transaction_id')::uuid;

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_agent_wallet
            AND available_cents = 4975
            AND reserved_cents = 3025
    );

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = v_account
            AND wallet_type = 'business'
            AND available_cents = 2000
            AND reserved_cents = 0
    );

    RAISE NOTICE 'PASS: Agent-only wallet reservation';

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE id = v_transaction
            AND wallet_id = v_agent_wallet
            AND boulio_margin_cents = 250
            AND operator_margin_cents = 275
            AND agent_margin_cents = 605
    );

    RAISE NOTICE 'PASS: Three-party transaction margins';

    v_settlement := public.commercial_settle_transaction(
        v_transaction, 'completed', NULL
    );

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_agent_wallet
            AND available_cents = 4975
            AND reserved_cents = 0
    );

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = v_account
            AND wallet_type = 'business'
            AND available_cents = 2275
    );

    RAISE NOTICE 'PASS: Operator profit credited after agent capture';

    ASSERT public.commercial_settle_transaction(
        v_transaction, 'completed', NULL
    ) = v_settlement;

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = v_account
            AND wallet_type = 'business'
            AND available_cents = 2275
    );

    RAISE NOTICE 'PASS: Operator profit credited only once';

END;
$test$;

ROLLBACK;
