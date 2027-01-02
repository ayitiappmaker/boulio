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
    v_wallet_id uuid;
    v_transaction_id uuid;
    v_settlement_id uuid;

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


    INSERT INTO public.commercial_wallets(
        account_id, wallet_type, available_cents
    ) VALUES (
        v_account, 'business', 5000
    ) RETURNING id INTO v_wallet_id;

    PERFORM public.commercial_record_ranged_authorization(
        v_auth, v_reference, 'production',
        v_supplier_id, 25, 3500, 2500, 0, v_expiry
    );

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = false
    WHERE singleton;

    BEGIN
        PERFORM public.commercial_prepare_ranged_confirmation(
            v_owner, v_auth, 2750, 3300, 3500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_RANGED_SALES_DISABLED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Ranged activation guard';

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = true
    WHERE singleton;

    BEGIN
        PERFORM public.commercial_prepare_ranged_confirmation(
            v_owner, v_auth, 2750, 3400, 3500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_PRICE_CHANGED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Incorrect accepted price rejected';

    UPDATE public.commercial_account_pricing_rules
    SET pricing_value = 30
    WHERE account_id = v_account
        AND pricing_scope = 'customer_sale';

    BEGIN
        PERFORM public.commercial_prepare_ranged_confirmation(
            v_owner, v_auth, 2750, 3300, 3500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_PRICE_CHANGED' THEN
            RAISE;
        END IF;
    END;

    UPDATE public.commercial_account_pricing_rules
    SET pricing_value = 20
    WHERE account_id = v_account
        AND pricing_scope = 'customer_sale';

    RAISE NOTICE 'PASS: Stale pricing rejected';

    v_result := public.commercial_prepare_ranged_confirmation(
        v_owner, v_auth, 2750, 3300, 3500, 'production'
    );

    ASSERT (v_result->>'confirmation_claimed')::boolean = true;
    ASSERT v_result->>'status' = 'processing';

    v_transaction_id := (v_result->>'transaction_id')::uuid;

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_wallet_id
            AND available_cents = 2250
            AND reserved_cents = 2750
    );

    RAISE NOTICE 'PASS: Atomic wallet reservation';

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE id = v_transaction_id
            AND product_id IS NULL
            AND ranged_authorization_id = v_auth
            AND boulio_wholesale_cents IS NULL
            AND boulio_margin_cents = 250
            AND business_margin_cents = 550
            AND supplier_transaction_id = v_supplier_id
    );

    RAISE NOTICE 'PASS: Direct-business profit attribution';

    v_replay := public.commercial_prepare_ranged_confirmation(
        v_owner, v_auth, 2750, 3300, 3500, 'production'
    );

    ASSERT (v_replay->>'confirmation_claimed')::boolean = false;
    ASSERT (v_replay->>'transaction_id')::uuid = v_transaction_id;

    ASSERT (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE wallet_id = v_wallet_id
            AND entry_type = 'reserve'
    ) = 1;

    RAISE NOTICE 'PASS: Duplicate reservation prevented';

    BEGIN
        PERFORM public.commercial_transition_ranged_authorization(
            v_auth, v_reference, 'production',
            'begin_cancellation', v_supplier_id
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'INVALID_RANGED_AUTHORIZATION_STATE' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Cancellation blocked after confirmation claim';

    -- Prepare a second purchase while the first is reserved.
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

    BEGIN
        PERFORM public.commercial_prepare_ranged_confirmation(
            v_owner, v_auth, 2750, 3300, 3500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'INSUFFICIENT_AVAILABLE_CREDIT' THEN
            RAISE;
        END IF;
    END;

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_ranged_authorizations
        WHERE id = v_auth
            AND status = 'authorized'
    );

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE ranged_authorization_id = v_auth
    );

    RAISE NOTICE 'PASS: Insufficient credit prevents confirmation';

    -- Simulated definitive supplier failure: release reservation.
    v_settlement_id := public.commercial_settle_transaction(
        v_transaction_id, 'failed', 'SUPPLIER_REJECTED'
    );

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_wallet_id
            AND available_cents = 5000
            AND reserved_cents = 0
    );

    RAISE NOTICE 'PASS: Failed sale releases reserved credit';

    -- Reserve the second purchase after credit is restored.
    v_result := public.commercial_prepare_ranged_confirmation(
        v_owner, v_auth, 2750, 3300, 3500, 'production'
    );

    ASSERT (v_result->>'confirmation_claimed')::boolean = true;

    v_transaction_id := (v_result->>'transaction_id')::uuid;

    -- Simulated definitive supplier success: capture reservation.
    v_settlement_id := public.commercial_settle_transaction(
        v_transaction_id, 'completed', NULL
    );

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_wallet_id
            AND available_cents = 2250
            AND reserved_cents = 0
    );

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE id = v_transaction_id
            AND status = 'completed'
            AND settlement_ledger_id = v_settlement_id
    );

    RAISE NOTICE 'PASS: Successful sale captures reserved credit';

    ASSERT public.commercial_settle_transaction(
        v_transaction_id, 'completed', NULL
    ) = v_settlement_id;

    RAISE NOTICE 'PASS: Settlement replay is idempotent';

END;
$test$;

ROLLBACK;
