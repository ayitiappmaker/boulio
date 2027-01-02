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
    v_transaction uuid;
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


    v_result := public.commercial_get_ranged_recovery_context(
        v_owner, v_auth
    );

    ASSERT (v_result->>'supplier_external_reference')::uuid
        = v_reference;
    ASSERT v_result->>'supplier_transaction_id' IS NULL;
    ASSERT v_result->>'transaction_id' IS NULL;

    RAISE NOTICE 'PASS: Original authorization recovery context';

    BEGIN
        PERFORM public.commercial_get_ranged_recovery_context(
            gen_random_uuid(), v_auth
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_SELLER_REQUIRED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Recovery access restricted to original seller';

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = false,
        supplier_submission_enabled = false,
        sales_enabled = false
    WHERE singleton;

    v_result :=
        public.commercial_record_ranged_recovered_cancellation(
            v_auth, v_reference, 'production', v_supplier_id
        );

    ASSERT v_result->>'status' = 'cancelled';

    v_replay :=
        public.commercial_record_ranged_recovered_cancellation(
            v_auth, v_reference, 'production', v_supplier_id
        );

    ASSERT v_replay = v_result;

    RAISE NOTICE 'PASS: Verified cancellation recovery while sales disabled';

    ASSERT NOT EXISTS (
        SELECT 1 FROM public.commercial_transactions
        WHERE account_id = v_account
    );

    RAISE NOTICE 'PASS: Preconfirmation recovery has no sale';

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = true,
        sales_enabled = true,
        supplier_submission_enabled = true
    WHERE singleton;

    INSERT INTO public.commercial_wallets(
        account_id, wallet_type, available_cents
    ) VALUES (
        v_account, 'business', 5000
    );

    v_request := gen_random_uuid();
    v_supplier_id := '9000000000000000002';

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
        v_supplier_id, 25, 3500, 2500, 0, v_expiry
    );

    v_result := public.commercial_prepare_ranged_confirmation(
        v_owner, v_auth, 2750, 3300, 3500, 'production'
    );

    v_transaction := (v_result->>'transaction_id')::uuid;

    v_result := public.commercial_get_ranged_recovery_context(
        v_owner, v_auth
    );

    ASSERT (v_result->>'transaction_id')::uuid = v_transaction;
    ASSERT v_result->>'transaction_status' = 'processing';

    RAISE NOTICE 'PASS: Recovery resolves existing wallet transaction';

    BEGIN
        PERFORM public.commercial_record_ranged_recovered_cancellation(
            v_auth, v_reference, 'production', v_supplier_id
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'INVALID_RANGED_AUTHORIZATION_STATE' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Preconfirmation cancellation cannot bypass settlement';

    BEGIN
        PERFORM public.commercial_record_supplier_outcome(
            v_transaction, v_reference, '99999999', 'completed'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'SUPPLIER_TRANSACTION_ID_MISMATCH' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Existing settlement rejects incorrect supplier ID';

    PERFORM public.commercial_record_supplier_outcome(
        v_transaction, v_reference, v_supplier_id, 'completed'
    );

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = v_account
            AND wallet_type = 'business'
            AND available_cents = 2250
            AND reserved_cents = 0
    );

    RAISE NOTICE 'PASS: Existing supplier settlement captures ranged credit';

END;
$test$;

ROLLBACK;
