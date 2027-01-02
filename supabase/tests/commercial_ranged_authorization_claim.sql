BEGIN;

UPDATE public.commercial_activation_controls
SET ranged_sales_enabled = true,
        catalog_enabled = true,
    sales_enabled = true,
    supplier_submission_enabled = true,
    live_funding_environment_configured = true
WHERE singleton;


DO $test$
DECLARE
    v_owner uuid := gen_random_uuid();
    v_outsider uuid := gen_random_uuid();
    v_account uuid := gen_random_uuid();
    v_request uuid := gen_random_uuid();
    v_product uuid;
    v_first jsonb;
    v_replay jsonb;
BEGIN
    IF current_database() <> 'b2b_agent_wallet_validation' THEN
        RAISE EXCEPTION 'Isolated validation database required';
    END IF;

    SELECT id INTO STRICT v_product
    FROM public.commercial_supplier_ranged_products
    WHERE supplier_environment = 'production'
        AND supplier_product_id = '42439'
        AND active = false;

    INSERT INTO auth.users(id)
    VALUES (v_owner), (v_outsider);

    INSERT INTO public.commercial_accounts(
        id, account_type, business_name, contact_email, status
    ) VALUES (
        v_account, 'operator', 'Synthetic RA04 Operator',
        'ra04-owner@example.invalid', 'active'
    );

    INSERT INTO public.commercial_memberships(
        account_id, user_id, role, status, account_type
    ) VALUES (
        v_account, v_owner, 'owner', 'active', 'operator'
    );

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = false
    WHERE singleton;

    BEGIN
        PERFORM public.commercial_begin_ranged_authorization(
            v_owner, v_account, v_request, v_product,
            '+50900000000', 2500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';

    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_RANGED_SALES_DISABLED' THEN
            RAISE;
        END IF;
    END;

    ASSERT NOT EXISTS (
        SELECT 1
        FROM public.commercial_ranged_authorizations
        WHERE account_id = v_account
    );

    RAISE NOTICE 'PASS: Disabled ranged sales prevent supplier claim';

    UPDATE public.commercial_activation_controls
    SET ranged_sales_enabled = true
    WHERE singleton;

    v_first := public.commercial_begin_ranged_authorization(
        v_owner, v_account, v_request, v_product,
        '+50900000000', 2500, 'production'
    );

    ASSERT (v_first->>'authorization_claimed')::boolean = true;
    ASSERT v_first->>'status' = 'authorizing';
    ASSERT v_first->>'supplier_external_reference' IS NOT NULL;

    RAISE NOTICE 'PASS: Initial authorization claim';

    v_replay := public.commercial_begin_ranged_authorization(
        v_owner, v_account, v_request, v_product,
        '+50900000000', 2500, 'production'
    );

    ASSERT (v_replay->>'authorization_claimed')::boolean = false;

    ASSERT v_replay->>'authorization_id' =
        v_first->>'authorization_id';

    ASSERT v_replay->>'supplier_external_reference' =
        v_first->>'supplier_external_reference';

    ASSERT (
        SELECT count(*)
        FROM public.commercial_ranged_authorizations
        WHERE account_id = v_account
    ) = 1;

    RAISE NOTICE 'PASS: Duplicate request not claimed again';

    BEGIN
        PERFORM public.commercial_begin_ranged_authorization(
            v_owner, v_account, v_request, v_product,
            '+50900000000', 2600, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RANGED_REQUEST_ID_CONFLICT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Changed amount with same request rejected';

    BEGIN
        PERFORM public.commercial_begin_ranged_authorization(
            v_outsider, v_account, gen_random_uuid(), v_product,
            '+50900000000', 2500, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_SELLER_REQUIRED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Unauthorized seller rejected';

    BEGIN
        PERFORM public.commercial_begin_ranged_authorization(
            v_owner, v_account, gen_random_uuid(), v_product,
            '+50900000000', 6000, 'production'
        );

        RAISE EXCEPTION 'TEST_FAILED';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RANGED_SOURCE_AMOUNT_OUT_OF_RANGE' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Out-of-range amount rejected';

    BEGIN
        UPDATE public.commercial_ranged_authorizations
        SET status = 'authorized'
        WHERE id = (v_first->>'authorization_id')::uuid;

        RAISE EXCEPTION 'TEST_FAILED';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;

    RAISE NOTICE 'PASS: Incomplete quote cannot become authorized';

    ASSERT NOT has_table_privilege(
        'authenticated',
        'public.commercial_ranged_authorizations',
        'SELECT'
    );

    ASSERT NOT has_table_privilege(
        'service_role',
        'public.commercial_ranged_authorizations',
        'UPDATE'
    );

    ASSERT NOT has_function_privilege(
        'authenticated',
        'public.commercial_begin_ranged_authorization(uuid,uuid,uuid,uuid,text,bigint,text)',
        'EXECUTE'
    );

    ASSERT has_function_privilege(
        'service_role',
        'public.commercial_begin_ranged_authorization(uuid,uuid,uuid,uuid,text,bigint,text)',
        'EXECUTE'
    );

    RAISE NOTICE 'PASS: Restricted authorization access';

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
