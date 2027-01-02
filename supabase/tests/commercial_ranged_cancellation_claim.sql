BEGIN;

DO $test$
DECLARE
    v_owner uuid := gen_random_uuid();
    v_account uuid := gen_random_uuid();
    v_request uuid := gen_random_uuid();
    v_product uuid;
    v_auth uuid;
    v_reference uuid;
    v_result jsonb;
    v_replay jsonb;
    v_expiry timestamptz := now() + interval '30 minutes';
    v_supplier_id text := '9000000000000000001';
    v_case integer;
    v_expected_error text;
BEGIN
    IF current_database() <> 'b2b_agent_wallet_validation' THEN
        RAISE EXCEPTION 'Isolated validation database required';
    END IF;

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = true,
        catalog_enabled = true,
        sales_enabled = true,
        supplier_submission_enabled = true,
        live_funding_environment_configured = true
    WHERE singleton;

    SELECT id INTO STRICT v_product
    FROM public.commercial_supplier_ranged_products
    WHERE supplier_environment = 'production'
        AND supplier_product_id = '42439'
        AND active = false;

    INSERT INTO auth.users(id)
    VALUES (v_owner);

    INSERT INTO public.commercial_accounts(
        id, account_type, business_name, contact_email, status
    ) VALUES (
        v_account, 'operator', 'Synthetic RA04 Operator',
        'ra04-result@example.invalid', 'active'
    );

    INSERT INTO public.commercial_memberships(
        account_id, user_id, role, status, account_type
    ) VALUES (
        v_account, v_owner, 'owner', 'active', 'operator'
    );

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
    ) VALUES (
        v_account, 'production', NULL,
        'customer_sale', 'percentage_markup', 20, true
    );

    PERFORM public.commercial_begin_ranged_authorization(
        v_owner, v_account, v_request, v_product,
        '+50900000000', 2500, 'production'
    );

    SELECT id, supplier_external_reference
    INTO STRICT v_auth, v_reference
    FROM public.commercial_ranged_authorizations
    WHERE account_id = v_account
        AND request_id = v_request;


    BEGIN
        PERFORM public.commercial_prepare_ranged_cancellation(
            v_owner, v_auth
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RANGED_SUPPLIER_ID_UNAVAILABLE' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Missing supplier identity requires recovery';

    PERFORM public.commercial_record_ranged_authorization(
        v_auth, v_reference, 'production',
        v_supplier_id, 25, 3500, 2500, 0, v_expiry
    );

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = false,
        supplier_submission_enabled = false,
        sales_enabled = false
    WHERE singleton;

    BEGIN
        PERFORM public.commercial_prepare_ranged_cancellation(
            gen_random_uuid(), v_auth
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_SELLER_REQUIRED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Unauthorized cancellation rejected';

    v_result := public.commercial_prepare_ranged_cancellation(
        v_owner, v_auth
    );

    ASSERT v_result->>'status' = 'cancelling';
    ASSERT (v_result->>'cancellation_claimed')::boolean = true;

    RAISE NOTICE 'PASS: Cancellation remains available when sales disabled';

    v_replay := public.commercial_prepare_ranged_cancellation(
        v_owner, v_auth
    );

    ASSERT (v_replay->>'cancellation_claimed')::boolean = false;

    RAISE NOTICE 'PASS: Duplicate cancellation claim prevented';

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE account_id = v_account
    );

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = v_account
    );

    RAISE NOTICE 'PASS: Cancellation creates no financial movement';

END;
$test$;

ROLLBACK;
