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


    INSERT INTO public.commercial_operator_pricing_settings(
        account_id, show_operator_profit_to_agents
    ) VALUES (
        v_account, false
    )
    ON CONFLICT (account_id) DO UPDATE
    SET show_operator_profit_to_agents = false;

    v_result := public.commercial_get_ranged_quote(
        v_agent_user, v_auth
    );

    ASSERT (v_result->>'quote_available')::boolean = true;
    ASSERT (v_result->>'selling_cents')::bigint = 3630;
    ASSERT (v_result->>'recipient_htg')::numeric = 3500;
    ASSERT v_result->>'purchase_cents' IS NULL;

    RAISE NOTICE 'PASS: Agent quotation and price privacy';

    ASSERT NOT (
        v_result ?| ARRAY[
            'supplier_cost_cents',
            'supplier_fee_cents',
            'boulio_wholesale_cents',
            'supplier_transaction_id',
            'supplier_external_reference'
        ]
    );

    RAISE NOTICE 'PASS: Internal supplier information excluded';

    UPDATE public.commercial_operator_pricing_settings
    SET show_operator_profit_to_agents = true
    WHERE account_id = v_account;

    v_result := public.commercial_get_ranged_quote(
        v_agent_user, v_auth
    );

    ASSERT (v_result->>'purchase_cents')::bigint = 3025;

    RAISE NOTICE 'PASS: Existing price visibility setting respected';

    BEGIN
        PERFORM public.commercial_get_ranged_quote(
            v_owner, v_auth
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_SELLER_REQUIRED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Another seller cannot read agent quotation';

    -- Expiration must not imply supplier cancellation.
    UPDATE public.commercial_ranged_authorizations
    SET expires_at = now() - interval '1 minute'
    WHERE id = v_auth;

    v_result := public.commercial_get_ranged_quote(
        v_agent_user, v_auth
    );

    ASSERT (v_result->>'quote_available')::boolean = false;
    ASSERT v_result->>'selling_cents' IS NULL;
    ASSERT v_result->>'status' = 'authorized';

    RAISE NOTICE 'PASS: Expired quotation unavailable';

    -- Verify direct-business price visibility.
    v_request := gen_random_uuid();

    PERFORM public.commercial_begin_ranged_authorization(
        v_owner, v_account, v_request, v_product,
        '+50900000000', 2500, 'production'
    );

    SELECT id, supplier_external_reference
    INTO STRICT v_auth, v_reference
    FROM public.commercial_ranged_authorizations
    WHERE account_id = v_account
        AND request_id = v_request;

    PERFORM public.commercial_record_ranged_authorization(
        v_auth, v_reference, 'production',
        '9000000000000000012',
        25, 3500, 2500, 0, now() + interval '30 minutes'
    );

    v_result := public.commercial_get_ranged_quote(
        v_owner, v_auth
    );

    ASSERT (v_result->>'purchase_cents')::bigint = 2750;
    ASSERT (v_result->>'selling_cents')::bigint = 3300;

    RAISE NOTICE 'PASS: Direct-business quotation preserved';

    ASSERT NOT has_function_privilege(
        'authenticated',
        'public.commercial_get_ranged_quote(uuid,uuid)',
        'EXECUTE'
    );

    ASSERT has_function_privilege(
        'service_role',
        'public.commercial_get_ranged_quote(uuid,uuid)',
        'EXECUTE'
    );

    RAISE NOTICE 'PASS: Server-only quotation access';

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE account_id = v_account
    );

    RAISE NOTICE 'PASS: Quotation does not create a sale';

END;
$test$;

ROLLBACK;
