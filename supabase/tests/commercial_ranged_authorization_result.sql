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

    -- Invalid responses must not modify the authorization.
    FOR v_case IN 1..5 LOOP
        v_expected_error := CASE v_case
            WHEN 1 THEN 'RANGED_AUTHORIZATION_IDENTITY_MISMATCH'
            WHEN 2 THEN 'RANGED_QUOTE_EXPIRED'
            WHEN 3 THEN 'RANGED_SOURCE_AMOUNT_OUT_OF_RANGE'
            WHEN 4 THEN 'RANGED_RECIPIENT_AMOUNT_OUT_OF_RANGE'
            WHEN 5 THEN 'RANGED_SUPPLIER_PRICE_OUTSIDE_CATALOG'
        END;

        BEGIN
            PERFORM public.commercial_record_ranged_authorization(
                v_auth,
                CASE WHEN v_case = 1
                    THEN gen_random_uuid()
                    ELSE v_reference END,
                'production',
                v_supplier_id,
                CASE WHEN v_case = 3 THEN 60 ELSE 25 END,
                CASE WHEN v_case = 4 THEN 8000 ELSE 3500 END,
                CASE WHEN v_case = 5 THEN 6000 ELSE 2500 END,
                0,
                CASE WHEN v_case = 2
                    THEN now() - interval '1 minute'
                    ELSE v_expiry END
            );

            RAISE EXCEPTION 'TEST_FAILED';

        EXCEPTION WHEN raise_exception THEN
            IF SQLERRM <> v_expected_error THEN
                RAISE;
            END IF;
        END;

        RAISE NOTICE 'PASS: %', v_expected_error;
    END LOOP;

    ASSERT EXISTS (
        SELECT 1
        FROM public.commercial_ranged_authorizations
        WHERE id = v_auth
            AND status = 'authorizing'
            AND selling_cents IS NULL
            AND supplier_transaction_id IS NULL
    );

    v_result :=
        public.commercial_record_ranged_authorization(
            v_auth, v_reference, 'production',
            v_supplier_id, 25, 3500, 2500, 0, v_expiry
        );

    ASSERT v_result->>'status' = 'authorized';
    ASSERT (v_result->>'recipient_htg')::numeric = 3500;
    ASSERT (v_result->>'supplier_cost_cents')::bigint = 2500;
    ASSERT (v_result->>'boulio_wholesale_cents')::bigint = 2750;
    ASSERT (v_result->>'purchase_cents')::bigint = 2750;
    ASSERT (v_result->>'selling_cents')::bigint = 3300;

    RAISE NOTICE 'PASS: Authorization and pricing snapshot';

    -- Changing pricing rules must not reprice a stored quote.
    UPDATE public.commercial_account_pricing_rules
    SET pricing_value = 30
    WHERE account_id = v_account
        AND pricing_scope = 'customer_sale';

    v_replay :=
        public.commercial_record_ranged_authorization(
            v_auth, v_reference, 'production',
            v_supplier_id, 25, 3500, 2500, 0, v_expiry
        );

    ASSERT v_replay = v_result;

    RAISE NOTICE 'PASS: Immutable authorization replay';

    BEGIN
        PERFORM public.commercial_record_ranged_authorization(
            v_auth, v_reference, 'production',
            v_supplier_id, 25, 3600, 2500, 0, v_expiry
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RANGED_AUTHORIZATION_RESULT_CONFLICT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Conflicting result rejected';

    ASSERT NOT has_function_privilege(
        'authenticated',
        'public.commercial_record_ranged_authorization(uuid,uuid,text,text,numeric,numeric,bigint,bigint,timestamptz)',
        'EXECUTE'
    );

    ASSERT has_function_privilege(
        'service_role',
        'public.commercial_record_ranged_authorization(uuid,uuid,text,text,numeric,numeric,bigint,bigint,timestamptz)',
        'EXECUTE'
    );

    RAISE NOTICE 'PASS: Restricted server access';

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

    RAISE NOTICE 'PASS: No financial mutation';
END;
$test$;

ROLLBACK;
