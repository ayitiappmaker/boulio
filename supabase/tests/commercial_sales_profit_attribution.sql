BEGIN;

DO $test$
DECLARE
    v_owner uuid := gen_random_uuid();
    v_agent_user uuid := gen_random_uuid();
    v_outsider uuid := gen_random_uuid();
    v_account uuid := gen_random_uuid();
    v_other_account uuid := gen_random_uuid();
    v_wallet uuid := gen_random_uuid();
    v_agent_wallet uuid;
    v_membership uuid;
    v_agent uuid;
    v_product uuid;
    v_request uuid := gen_random_uuid();
    v_transaction uuid;
    v_purchase bigint;
    v_selling bigint;
    v_error text;
    v_seller uuid;
    v_target uuid;
    v_case integer;
    v_balance jsonb;
BEGIN
    IF current_database() <> 'b2b_agent_wallet_validation' THEN
        RAISE EXCEPTION 'isolated agent wallet database required';
    END IF;

    UPDATE public.commercial_activation_controls
    SET catalog_enabled = true,
        sales_enabled = true,
        supplier_submission_enabled = true,
        live_funding_environment_configured = true
    WHERE singleton;

    INSERT INTO auth.users(id)
    VALUES (v_owner),(v_agent_user),(v_outsider);

    INSERT INTO public.commercial_accounts(
        id,account_type,business_name,contact_email,status
    ) VALUES
        (v_account,'operator','Synthetic Operator',
         'sale-owner@example.invalid','active'),
        (v_other_account,'operator','Other Operator',
         'sale-other@example.invalid','active');

    INSERT INTO public.commercial_memberships(
        account_id,user_id,role,status,account_type
    ) VALUES
        (v_account,v_owner,'owner','active','operator'),
        (v_other_account,v_outsider,'owner','active','operator');

    INSERT INTO public.commercial_memberships(
        account_id,user_id,role,status,account_type
    ) VALUES (
        v_account,v_agent_user,'agent','pending','operator'
    ) RETURNING id INTO v_membership;

    INSERT INTO public.commercial_agents(
        operator_account_id,membership_id,display_name,status
    ) VALUES (
        v_account,v_membership,'Synthetic Agent','pending'
    ) RETURNING id INTO v_agent;

    INSERT INTO public.commercial_wallets(
        id,account_id,wallet_type,available_cents
    ) VALUES (v_wallet,v_account,'business',5000);

    -- Denied sellers must fail before product or wallet mutation.
    FOR v_case IN 1..3 LOOP
        v_seller := CASE
            WHEN v_case = 1 THEN v_agent_user
            WHEN v_case = 2 THEN v_outsider
            ELSE NULL
        END;

        BEGIN
            PERFORM public.commercial_prepare_sale(
                v_seller,v_account,gen_random_uuid(),
                gen_random_uuid(),'+50912345678',
                100,200,'Digicel',true,'production'
            );
            RAISE EXCEPTION 'unauthorized sale accepted';
        EXCEPTION WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
            IF v_error IS DISTINCT FROM (CASE
                WHEN v_case = 3 THEN 'AUTHENTICATION_REQUIRED'
                ELSE 'COMMERCIAL_SELLER_REQUIRED'
            END) THEN
                RAISE;
            END IF;
        END;
    END LOOP;

    RAISE NOTICE 'PASS: Pending, outsider and anonymous sellers denied';

    -- Pending agent cannot read shared credit.
    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    BEGIN
        PERFORM public.commercial_get_wallet_balance(v_account);
        RAISE EXCEPTION 'pending wallet access accepted';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'COMMERCIAL_ACCESS_DENIED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Pending agent wallet access denied';


    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    PERFORM public.commercial_set_agent_status(
        v_account,v_agent,'active'
    );

    -- Authorized sellers must reach product validation.
    FOR v_case IN 1..2 LOOP
        v_seller := CASE
            WHEN v_case = 1 THEN v_owner
            ELSE v_agent_user
        END;

        BEGIN
            PERFORM public.commercial_prepare_sale(
                v_seller,v_account,gen_random_uuid(),
                gen_random_uuid(),'+50912345678',
                100,200,'Digicel',true,'production'
            );
            RAISE EXCEPTION 'missing product accepted';
        EXCEPTION WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
            IF v_error <> 'SUPPLIER_PRODUCT_UNAVAILABLE' THEN
                RAISE;
            END IF;
        END;
    END LOOP;

    RAISE NOTICE 'PASS: Owner and active agent reach product validation';

    -- Owner retains credit; unfunded agent starts at zero.
    FOR v_case IN 1..2 LOOP
        v_seller := CASE
            WHEN v_case = 1 THEN v_owner
            ELSE v_agent_user
        END;

        PERFORM set_config(
            'request.jwt.claim.sub',v_seller::text,true
        );

        v_balance :=
            public.commercial_get_wallet_balance(v_account);

        IF (v_balance->>'available_cents')::bigint
                IS DISTINCT FROM (CASE
                    WHEN v_case = 1 THEN 5000::bigint
                    ELSE 0::bigint
                END)
           OR (v_balance->>'spending_restricted')::boolean
                IS DISTINCT FROM false
           OR (v_balance->>'membership_role')
                IS DISTINCT FROM (CASE
                    WHEN v_case = 1 THEN 'owner'
                    ELSE 'agent'
                END)
           OR (v_case = 2 AND
               (v_balance->>'can_fund')::boolean
                   IS DISTINCT FROM false)
        THEN
            RAISE EXCEPTION 'incorrect isolated wallet: %',v_balance;
        END IF;
    END LOOP;

    RAISE NOTICE 'PASS: Owner and unfunded agent balances isolated';
    RAISE NOTICE 'PASS: Agent funding permission denied';

    BEGIN
        PERFORM public.commercial_get_wallet_balance(v_other_account);
        RAISE EXCEPTION 'cross-operator wallet access accepted';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'COMMERCIAL_ACCESS_DENIED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Cross-operator wallet access denied';


    BEGIN
        PERFORM public.commercial_prepare_sale(
            v_agent_user,v_other_account,gen_random_uuid(),
            gen_random_uuid(),'+50912345678',
            100,200,'Digicel',true,'production'
        );
        RAISE EXCEPTION 'cross-operator sale accepted';
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
        IF v_error <> 'COMMERCIAL_SELLER_REQUIRED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Cross-operator sale denied';

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    PERFORM public.commercial_set_agent_status(
        v_account,v_agent,'suspended'
    );

    BEGIN
        PERFORM public.commercial_prepare_sale(
            v_agent_user,v_account,gen_random_uuid(),
            gen_random_uuid(),'+50912345678',
            100,200,'Digicel',true,'production'
        );
        RAISE EXCEPTION 'suspended agent sale accepted';
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
        IF v_error <> 'COMMERCIAL_SELLER_REQUIRED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Suspended agent denied';

    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    BEGIN
        PERFORM public.commercial_get_wallet_balance(v_account);
        RAISE EXCEPTION 'suspended wallet access accepted';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'COMMERCIAL_ACCESS_DENIED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Suspended agent wallet access denied';


    IF EXISTS (
        SELECT 1 FROM public.commercial_transactions
        WHERE account_id IN (v_account,v_other_account)
    ) OR EXISTS (
        SELECT 1 FROM public.commercial_credit_ledger
        WHERE wallet_id = v_wallet
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 5000
          AND reserved_cents = 0
          AND deficit_cents = 0
    ) THEN
        RAISE EXCEPTION 'unexpected financial mutation';
    END IF;

    RAISE NOTICE 'PASS: No unauthorized financial mutation';

    -- Synthetic verified product.
    INSERT INTO public.commercial_supplier_products(
        supplier,supplier_environment,supplier_product_id,
        country_code,carrier,product_type,product_name,
        supplier_cost_usd,supplier_fee_usd,
        recipient_benefits,source_fetched_at
    ) VALUES (
        'dtone','production','h11-agent-sale-synthetic',
        'HTI','Digicel','airtime','Synthetic recharge',
        4,0,'[{}]'::jsonb,now()
    ) RETURNING id INTO v_product;

    UPDATE public.commercial_supplier_products
    SET fulfillment_mode = 'fixed'
    WHERE id = v_product;

    UPDATE public.commercial_supplier_products
    SET verified_at = now(),
        verification_reference = 'H11 synthetic test only',
        active = true
    WHERE id = v_product;

    INSERT INTO public.commercial_wholesale_pricing_rules(
        supplier_environment,supplier_product_id,
        pricing_method,pricing_value,active
    ) VALUES (
        'production',v_product,'fixed_price',4.50,true
    );

    INSERT INTO public.commercial_account_pricing_rules(
        account_id,supplier_environment,supplier_product_id,
        pricing_scope,pricing_method,pricing_value,active
    ) VALUES (
        v_account,'production',v_product,
        'customer_sale','fixed_price',6.00,true
    );

    -- Reactivate agent.
    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    PERFORM public.commercial_set_agent_status(
        v_account,v_agent,'active'
    );


    -- Configure agent-specific wholesale and retail prices.

    INSERT INTO public.commercial_account_pricing_rules(
        account_id,supplier_environment,supplier_product_id,
        agent_id,pricing_scope,pricing_method,pricing_value,active
    ) VALUES
        (
            v_account,'production',v_product,v_agent,
            'agent_purchase','fixed_price',5.00,true
        ),
        (
            v_account,'production',v_product,v_agent,
            'agent_customer_sale','fixed_price',6.00,true
        );

    IF public.commercial_calculate_wholesale_price(
        v_product,'production'
    ) IS DISTINCT FROM 4.50::numeric
    OR public.commercial_calculate_agent_wholesale_price(
        v_account,v_agent,v_product,'production'
    ) IS DISTINCT FROM 5.00::numeric
    OR public.commercial_calculate_agent_retail_price(
        v_account,v_agent,v_product,'production'
    ) IS DISTINCT FROM 6.00::numeric
    THEN
        RAISE EXCEPTION 'incorrect pricing fixture';
    END IF;

    RAISE NOTICE 'PASS: Three-party pricing fixture configured';


    -- Allocate $20 to the agent.

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    PERFORM public.commercial_transfer_agent_credit(
        v_account,v_agent,gen_random_uuid(),
        'allocate',2000
    );

    SELECT id INTO STRICT v_agent_wallet
    FROM public.commercial_wallets
    WHERE account_id = v_account
      AND agent_id = v_agent
      AND wallet_type = 'agent';

    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    -- Verify catalog pricing before reservation.
    DECLARE
        v_catalog jsonb;
        v_item jsonb;
    BEGIN
        v_catalog := public.commercial_get_catalog(v_account);

        SELECT item INTO STRICT v_item
        FROM jsonb_array_elements(v_catalog->'products') AS item
        WHERE item->>'product_id' = v_product::text;

        IF v_catalog->>'membership_role' IS DISTINCT FROM 'agent'
        OR (v_item->>'purchase_price_usd')::numeric
            IS DISTINCT FROM 5.00::numeric
        OR (v_item->>'selling_price_usd')::numeric
            IS DISTINCT FROM 6.00::numeric
        OR (v_item->>'gross_profit_usd')::numeric
            IS DISTINCT FROM 1.00::numeric
        OR (v_item->>'gross_margin_percent')::numeric
            IS DISTINCT FROM 16.67::numeric
        OR v_item ? 'operator_gross_profit_usd'
        THEN
            RAISE EXCEPTION 'incorrect agent catalog: %', v_item;
        END IF;

        RAISE NOTICE 'PASS: Agent catalog pricing and profit privacy';

        INSERT INTO public.commercial_operator_pricing_settings(
            account_id,show_operator_profit_to_agents
        ) VALUES (
            v_account,true
        )
        ON CONFLICT (account_id) DO UPDATE
        SET show_operator_profit_to_agents = true;

        v_catalog := public.commercial_get_catalog(v_account);

        SELECT item INTO STRICT v_item
        FROM jsonb_array_elements(v_catalog->'products') AS item
        WHERE item->>'product_id' = v_product::text;

        IF (v_item->>'operator_gross_profit_usd')::numeric
            IS DISTINCT FROM 0.50::numeric
        OR (v_item->>'gross_profit_usd')::numeric
            IS DISTINCT FROM 1.00::numeric
        THEN
            RAISE EXCEPTION 'incorrect separate profit disclosure';
        END IF;

        RAISE NOTICE 'PASS: Separate operator profit disclosure';

        UPDATE public.commercial_operator_pricing_settings
        SET show_operator_profit_to_agents = false
        WHERE account_id = v_account;

        PERFORM set_config(
            'request.jwt.claim.sub',v_owner::text,true
        );

        v_catalog := public.commercial_get_catalog(v_account);

        SELECT item INTO STRICT v_item
        FROM jsonb_array_elements(v_catalog->'products') AS item
        WHERE item->>'product_id' = v_product::text;

        IF v_catalog->>'membership_role' IS DISTINCT FROM 'owner'
        OR (v_item->>'purchase_price_usd')::numeric
            IS DISTINCT FROM 4.50::numeric
        OR (v_item->>'selling_price_usd')::numeric
            IS DISTINCT FROM 6.00::numeric
        OR (v_item->>'gross_profit_usd')::numeric
            IS DISTINCT FROM 1.50::numeric
        OR v_item ? 'operator_gross_profit_usd'
        THEN
            RAISE EXCEPTION 'owner catalog pricing changed';
        END IF;

        RAISE NOTICE 'PASS: Owner catalog pricing preserved';

        PERFORM set_config(
            'request.jwt.claim.sub',v_agent_user::text,true
        );
    END;

    -- Reserve the agent's confirmed purchase price.

    v_transaction := public.commercial_reserve_transaction(
        v_account,v_request,v_product,
        '+50912345678',500,600
    );

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE id = v_transaction
          AND wallet_id = v_agent_wallet
          AND boulio_wholesale_cents = 450
          AND purchase_cents = 500
          AND selling_cents = 600
          AND boulio_margin_cents = 50
          AND operator_margin_cents = 50
          AND agent_margin_cents = 100
          AND status = 'reserved'
    ) THEN
        RAISE EXCEPTION 'incorrect financial attribution';
    END IF;

    RAISE NOTICE 'PASS: Three-party profit attribution';

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1500
          AND reserved_cents = 500
          AND deficit_cents = 0
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 3000
          AND reserved_cents = 0
    ) THEN
        RAISE EXCEPTION 'incorrect reservation balances';
    END IF;

    RAISE NOTICE 'PASS: Agent purchase reserved independently';

    -- Reject wholesale snapshot modification.

    BEGIN
        UPDATE public.commercial_transactions
        SET boulio_wholesale_cents = 460
        WHERE id = v_transaction;

        RAISE EXCEPTION 'snapshot modification accepted';

    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <>
            'COMMERCIAL_TRANSACTION_SNAPSHOT_IMMUTABLE'
        THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Wholesale snapshot immutable';

    -- Prepare and simulate successful supplier fulfillment.

    PERFORM public.commercial_prepare_sale(
        v_agent_user,v_account,v_request,v_product,
        '+50912345678',500,600,
        'Digicel',true,'production'
    );

    UPDATE public.commercial_transactions
    SET supplier_transaction_id =
        'synthetic-' || v_transaction::text
    WHERE id = v_transaction;

    PERFORM public.commercial_settle_transaction(
        v_transaction,'completed',NULL
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1500
          AND reserved_cents = 0
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 3050
          AND reserved_cents = 0
          AND deficit_cents = 0
    ) THEN
        RAISE EXCEPTION 'incorrect completed sale balances';
    END IF;

    RAISE NOTICE 'PASS: Agent capture and operator profit credit';

    -- Verify the dedicated profit ledger entry.

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_credit_ledger
        WHERE wallet_id = v_wallet
          AND operation_id = v_transaction
          AND entry_type = 'profit_credit'
          AND available_delta_cents = 50
          AND reserved_delta_cents = 0
          AND deficit_delta_cents = 0
          AND reference_type = 'commercial_transaction'
          AND reference_id = v_transaction::text
    ) THEN
        RAISE EXCEPTION 'missing operator profit ledger';
    END IF;

    RAISE NOTICE 'PASS: Dedicated profit ledger verified';

    -- Duplicate settlement must not duplicate financial movements.

    PERFORM public.commercial_settle_transaction(
        v_transaction,'completed',NULL
    );

    IF (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE reference_type = 'commercial_transaction'
          AND reference_id = v_transaction::text
          AND entry_type = 'profit_credit'
    ) <> 1 OR (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE reference_type = 'commercial_transaction'
          AND reference_id = v_transaction::text
          AND entry_type = 'capture'
    ) <> 1 OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 3050
    ) THEN
        RAISE EXCEPTION 'duplicate settlement movement';
    END IF;

    RAISE NOTICE 'PASS: Settlement idempotency preserved';


    -- Failed sale must release funds without operator profit.

    v_transaction := public.commercial_reserve_transaction(
        v_account,gen_random_uuid(),v_product,
        '+50912345678',500,600
    );

    PERFORM public.commercial_settle_transaction(
        v_transaction,'failed','SYNTHETIC_TEST_FAILURE'
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1500
          AND reserved_cents = 0
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 3050
    ) OR EXISTS (
        SELECT 1 FROM public.commercial_credit_ledger
        WHERE reference_type = 'commercial_transaction'
          AND reference_id = v_transaction::text
          AND entry_type = 'profit_credit'
    ) THEN
        RAISE EXCEPTION 'failed sale accounting incorrect';
    END IF;

    RAISE NOTICE 'PASS: Failed sale released funds without profit';

    -- Unresolved sale must retain the reservation.

    v_request := gen_random_uuid();

    v_transaction := public.commercial_reserve_transaction(
        v_account,v_request,v_product,
        '+50912345678',500,600
    );

    PERFORM public.commercial_prepare_sale(
        v_agent_user,v_account,v_request,v_product,
        '+50912345678',500,600,
        'Digicel',true,'production'
    );

    UPDATE public.commercial_transactions
    SET status = 'unresolved',
        supplier_transaction_id =
            'synthetic-' || v_transaction::text
    WHERE id = v_transaction;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1000
          AND reserved_cents = 500
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 3050
    ) OR EXISTS (
        SELECT 1 FROM public.commercial_credit_ledger
        WHERE reference_type = 'commercial_transaction'
          AND reference_id = v_transaction::text
          AND entry_type = 'profit_credit'
    ) THEN
        RAISE EXCEPTION 'unresolved sale accounting incorrect';
    END IF;

    RAISE NOTICE 'PASS: Unresolved sale retains reserved funds';

    -- Independent sale recovery validation.
    DECLARE
        v_independent uuid;
        v_independent_request uuid := gen_random_uuid();
        v_constraint text;
        v_recovery jsonb;
    BEGIN
        v_independent := public.commercial_reserve_transaction(
            v_account,v_independent_request,v_product,
            '+50912345679',500,600
        );

        IF NOT EXISTS (
            SELECT 1 FROM public.commercial_wallets
            WHERE id = v_agent_wallet
              AND available_cents = 500
              AND reserved_cents = 1000
        ) THEN
            RAISE EXCEPTION 'independent reservation incorrect';
        END IF;

        RAISE NOTICE 'PASS: Independent sale allowed with unresolved sale';

        BEGIN
            PERFORM public.commercial_reserve_transaction(
                v_account,gen_random_uuid(),v_product,
                '+50912345678',500,600
            );

            RAISE EXCEPTION 'duplicate pending purchase accepted';

        EXCEPTION WHEN unique_violation THEN
            GET STACKED DIAGNOSTICS
                v_constraint = CONSTRAINT_NAME;

            IF v_constraint IS DISTINCT FROM
                'commercial_one_pending_purchase_per_wallet'
            THEN
                RAISE;
            END IF;
        END;

        IF NOT EXISTS (
            SELECT 1 FROM public.commercial_wallets
            WHERE id = v_agent_wallet
              AND available_cents = 500
              AND reserved_cents = 1000
        ) THEN
            RAISE EXCEPTION 'duplicate rejection mutated wallet';
        END IF;

        RAISE NOTICE 'PASS: Duplicate pending purchase rejected';
        RAISE NOTICE 'PASS: Duplicate rejection preserved wallet';

        v_recovery := public.commercial_get_sale_status(
            v_account,v_request
        );

        IF (v_recovery->>'transaction_id')
                IS DISTINCT FROM v_transaction::text
            OR (v_recovery->>'recipient_phone')
                IS DISTINCT FROM '+50912345678'
            OR (v_recovery->>'status')
                IS DISTINCT FROM 'unresolved'
            OR (v_recovery->>'purchase_cents')
                IS DISTINCT FROM '500'
        THEN
            RAISE EXCEPTION 'original recovery snapshot incorrect';
        END IF;

        RAISE NOTICE 'PASS: Original unresolved sale remains recoverable';

        PERFORM public.commercial_prepare_sale(
            v_agent_user,v_account,v_independent_request,v_product,
            '+50912345679',500,600,
            'Digicel',true,'production'
        );

        UPDATE public.commercial_transactions
        SET supplier_transaction_id =
            'synthetic-' || v_independent::text
        WHERE id = v_independent;

        PERFORM public.commercial_settle_transaction(
            v_independent,'completed',NULL
        );

        IF NOT EXISTS (
            SELECT 1 FROM public.commercial_wallets
            WHERE id = v_agent_wallet
              AND available_cents = 500
              AND reserved_cents = 500
        ) OR NOT EXISTS (
            SELECT 1 FROM public.commercial_wallets
            WHERE id = v_wallet
              AND available_cents = 3100
        ) OR NOT EXISTS (
            SELECT 1 FROM public.commercial_transactions
            WHERE id = v_transaction
              AND status = 'unresolved'
        ) THEN
            RAISE EXCEPTION 'independent settlement incorrect';
        END IF;

        RAISE NOTICE 'PASS: Independent sale settled correctly';
        RAISE NOTICE 'PASS: Original unresolved reservation preserved';

        -- Roll back only this additional synthetic scenario.
        RAISE EXCEPTION USING
            ERRCODE = 'ZX001',
            MESSAGE = 'ROLLBACK_INDEPENDENT_SALE_FIXTURE';

    EXCEPTION WHEN SQLSTATE 'ZX001' THEN
        NULL;
    END;


    -- Simulate operator deficit after the sale was reserved.
    -- Synthetic regression fixture only.

    UPDATE public.commercial_wallets
    SET available_cents = 0,
        deficit_cents = 30
    WHERE id = v_wallet;

    PERFORM public.commercial_settle_transaction(
        v_transaction,'completed',NULL
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 20
          AND reserved_cents = 0
          AND deficit_cents = 0
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1000
          AND reserved_cents = 0
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_credit_ledger
        WHERE wallet_id = v_wallet
          AND operation_id = v_transaction
          AND entry_type = 'profit_credit'
          AND available_delta_cents = 20
          AND reserved_delta_cents = 0
          AND deficit_delta_cents = -30
    ) THEN
        RAISE EXCEPTION 'operator deficit recovery incorrect';
    END IF;

    RAISE NOTICE 'PASS: Operator profit recovers deficit first';


    -- Direct business sales must preserve existing economics.

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    -- Restore sufficient synthetic operator credit.

    UPDATE public.commercial_wallets
    SET available_cents = 3000,
        deficit_cents = 0
    WHERE id = v_wallet;

    v_request := gen_random_uuid();

    v_transaction := public.commercial_reserve_transaction(
        v_account,v_request,v_product,
        '+50912345678',450,600
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_transactions
        WHERE id = v_transaction
          AND wallet_id = v_wallet
          AND boulio_wholesale_cents IS NULL
          AND purchase_cents = 450
          AND selling_cents = 600
          AND boulio_margin_cents = 50
          AND business_margin_cents = 150
          AND operator_margin_cents IS NULL
          AND agent_margin_cents IS NULL
    ) THEN
        RAISE EXCEPTION 'direct business economics changed';
    END IF;

    RAISE NOTICE 'PASS: Direct business pricing preserved';

    PERFORM public.commercial_prepare_sale(
        v_owner,v_account,v_request,v_product,
        '+50912345678',450,600,
        'Digicel',true,'production'
    );

    UPDATE public.commercial_transactions
    SET supplier_transaction_id =
        'synthetic-' || v_transaction::text
    WHERE id = v_transaction;

    PERFORM public.commercial_settle_transaction(
        v_transaction,'completed',NULL
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 2550
          AND reserved_cents = 0
    ) OR EXISTS (
        SELECT 1 FROM public.commercial_credit_ledger
        WHERE reference_type = 'commercial_transaction'
          AND reference_id = v_transaction::text
          AND entry_type = 'profit_credit'
    ) THEN
        RAISE EXCEPTION 'direct business settlement changed';
    END IF;

    RAISE NOTICE 'PASS: Direct business settlement preserved';

    -- Legacy rows must retain their original margin formulas.

    IF EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE boulio_wholesale_cents IS NULL
          AND (
              boulio_margin_cents IS DISTINCT FROM
                  purchase_cents
                  - supplier_cost_cents
                  - supplier_fee_cents
              OR business_margin_cents IS DISTINCT FROM
                  selling_cents - purchase_cents
              OR operator_margin_cents IS NOT NULL
              OR agent_margin_cents IS NOT NULL
          )
    ) THEN
        RAISE EXCEPTION 'legacy margin compatibility failure';
    END IF;

    RAISE NOTICE 'PASS: Legacy margin formulas preserved';


    -- Reprocessing must preserve the original agent economics.

    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    v_transaction := public.commercial_reserve_transaction(
        v_account,gen_random_uuid(),v_product,
        '+50912345678',500,600
    );

    UPDATE public.commercial_transactions
    SET supplier_transaction_id =
        'synthetic-' || v_transaction::text
    WHERE id = v_transaction;

    PERFORM public.commercial_settle_transaction(
        v_transaction,'failed','SUPPLIER_REJECTED'
    );

    DECLARE
        v_retry_request uuid := gen_random_uuid();
        v_retry_result jsonb;
        v_replay_result jsonb;
        v_replacement_id uuid;
        v_supplier_id text;
        v_external_reference uuid;
    BEGIN
        SELECT supplier_transaction_id,
               supplier_external_reference
        INTO STRICT v_supplier_id,v_external_reference
        FROM public.commercial_transactions
        WHERE id = v_transaction;

        PERFORM set_config(
            'request.jwt.claim.sub',v_owner::text,true
        );

        v_retry_result := public.commercial_prepare_reprocessing(
            v_owner,v_transaction,v_retry_request,
            'Synthetic profit attribution validation',
            v_supplier_id,v_external_reference
        );

        v_replacement_id :=
            (v_retry_result->>'transaction_id')::uuid;

        IF NOT EXISTS (
            SELECT 1 FROM public.commercial_transactions
            WHERE id = v_replacement_id
              AND wallet_id = v_agent_wallet
              AND boulio_wholesale_cents = 450
              AND purchase_cents = 500
              AND selling_cents = 600
              AND operator_margin_cents = 50
              AND agent_margin_cents = 100
              AND status = 'processing'
        ) OR NOT EXISTS (
            SELECT 1 FROM public.commercial_wallets
            WHERE id = v_agent_wallet
              AND available_cents = 500
              AND reserved_cents = 500
        ) THEN
            RAISE EXCEPTION 'reprocessing economics incorrect';
        END IF;

        RAISE NOTICE 'PASS: Reprocessing preserved agent economics';

        v_replay_result := public.commercial_prepare_reprocessing(
            v_owner,v_transaction,v_retry_request,
            'Synthetic profit attribution validation',
            v_supplier_id,v_external_reference
        );

        IF (v_replay_result->>'transaction_id')::uuid
            IS DISTINCT FROM v_replacement_id
        OR (v_replay_result->>'idempotent')::boolean
            IS DISTINCT FROM true
        OR (v_replay_result->>'submission_authorized')::boolean
            IS DISTINCT FROM false
        THEN
            RAISE EXCEPTION 'reprocessing replay incorrect';
        END IF;

        RAISE NOTICE 'PASS: Reprocessing idempotency preserved';

        UPDATE public.commercial_transactions
        SET supplier_transaction_id =
            'synthetic-' || v_replacement_id::text
        WHERE id = v_replacement_id;

        PERFORM public.commercial_settle_transaction(
            v_replacement_id,'completed',NULL
        );

        IF NOT EXISTS (
            SELECT 1 FROM public.commercial_wallets
            WHERE id = v_agent_wallet
              AND available_cents = 500
              AND reserved_cents = 0
        ) OR NOT EXISTS (
            SELECT 1 FROM public.commercial_wallets
            WHERE id = v_wallet
              AND available_cents = 2600
              AND reserved_cents = 0
        ) OR EXISTS (
            SELECT 1 FROM public.commercial_credit_ledger
            WHERE reference_type = 'commercial_transaction'
              AND reference_id = v_transaction::text
              AND entry_type = 'profit_credit'
        ) OR (
            SELECT count(*)
            FROM public.commercial_credit_ledger
            WHERE reference_type = 'commercial_transaction'
              AND reference_id = v_replacement_id::text
              AND entry_type = 'profit_credit'
              AND available_delta_cents = 50
        ) <> 1 THEN
            RAISE EXCEPTION 'reprocessing settlement incorrect';
        END IF;

        RAISE NOTICE 'PASS: Reprocessed sale credited operator once';

    END;


    -- Validate operator dashboard financial attribution.

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    DECLARE
        v_report jsonb;
    BEGIN
        v_report := public.commercial_dashboard_reporting(
            v_account,
            now() - interval '1 day',
            now() + interval '1 day',
            'UTC'
        );

        IF (v_report->>'completed_sales')::bigint
            IS DISTINCT FROM 4::bigint
        OR (v_report->>'revenue_cents')::bigint
            IS DISTINCT FROM 2100::bigint
        OR (v_report->>'purchase_cents')::bigint
            IS DISTINCT FROM 1800::bigint
        OR (v_report->>'gross_profit_cents')::bigint
            IS DISTINCT FROM 300::bigint
        OR (v_report->>'profit_margin_percent')::numeric
            IS DISTINCT FROM 14.29::numeric
        THEN
            RAISE EXCEPTION
                'incorrect operator dashboard totals: %',
                v_report;
        END IF;

        RAISE NOTICE
            'PASS: Operator dashboard financial attribution';

        IF (
            SELECT COALESCE(
                SUM((item->>'revenue_cents')::bigint),0
            )
            FROM jsonb_array_elements(
                v_report->'sales_series'
            ) AS item
        ) <> 2100 OR (
            SELECT COALESCE(
                SUM((item->>'gross_profit_cents')::bigint),0
            )
            FROM jsonb_array_elements(
                v_report->'sales_series'
            ) AS item
        ) <> 300 THEN
            RAISE EXCEPTION 'incorrect dashboard sales series';
        END IF;

        RAISE NOTICE
            'PASS: Operator dashboard daily trends';

        IF EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
                v_report->'recent_transactions'
            ) AS item
            JOIN public.commercial_transactions t
              ON t.id = (item->>'transaction_id')::uuid
            WHERE (item->>'selling_cents')::bigint
                IS DISTINCT FROM (
                    CASE
                        WHEN t.boulio_wholesale_cents IS NOT NULL
                            THEN t.purchase_cents
                        ELSE t.selling_cents
                    END
                )
            OR (item->>'gross_profit_cents')::bigint
                IS DISTINCT FROM (
                    CASE WHEN t.status = 'completed'
                        THEN COALESCE(
                            t.operator_margin_cents,
                            t.business_margin_cents
                        )
                        ELSE NULL
                    END
                )
        ) THEN
            RAISE EXCEPTION
                'incorrect recent transaction attribution';
        END IF;

        RAISE NOTICE
            'PASS: Operator recent transaction attribution';

    END;


    PERFORM set_config(
        'request.jwt.claim.sub', v_agent_user::text, true
    );

    DECLARE
        v_agent_report jsonb;
    BEGIN
        v_agent_report :=
            public.commercial_agent_dashboard_reporting(
                v_account,
                now() - interval '1 day',
                now() + interval '1 day',
                'UTC'
            );

        IF (v_agent_report->>'completed_sales')::bigint
            IS DISTINCT FROM 3::bigint
        OR (v_agent_report->>'revenue_cents')::bigint
            IS DISTINCT FROM 1800::bigint
        OR (v_agent_report->>'purchase_cents')::bigint
            IS DISTINCT FROM 1500::bigint
        OR (v_agent_report->>'gross_profit_cents')::bigint
            IS DISTINCT FROM 300::bigint
        OR (v_agent_report->>'profit_margin_percent')::numeric
            IS DISTINCT FROM 16.67::numeric
        THEN
            RAISE EXCEPTION
                'incorrect agent dashboard totals: %',
                v_agent_report;
        END IF;

        RAISE NOTICE
            'PASS: Agent dashboard financial attribution';

        IF EXISTS (
            SELECT 1
            FROM jsonb_array_elements(
                v_agent_report->'recent_transactions'
            ) AS item
            JOIN public.commercial_transactions t
              ON t.id = (item->>'transaction_id')::uuid
            WHERE t.wallet_id IS DISTINCT FROM v_agent_wallet
        ) THEN
            RAISE EXCEPTION 'agent reporting wallet isolation failed';
        END IF;

        RAISE NOTICE
            'PASS: Agent dashboard wallet isolation';

        IF NOT EXISTS (
            SELECT 1
            FROM public.commercial_transaction_history(
                v_account, 50, NULL, NULL
            ) h
            JOIN public.commercial_transactions t
              ON t.id = h.transaction_id
            WHERE t.wallet_id = v_agent_wallet
              AND t.created_by = v_owner
              AND t.status = 'completed'
        ) THEN
            RAISE EXCEPTION 'reprocessed agent sale missing';
        END IF;

        RAISE NOTICE
            'PASS: Agent reprocessed transaction visibility';
    END;


    DECLARE
        v_second_user uuid := gen_random_uuid();
        v_second_membership uuid;
        v_second_agent uuid;
        v_second_report jsonb;
    BEGIN
        INSERT INTO auth.users(id)
        VALUES (v_second_user);

        INSERT INTO public.commercial_memberships(
            account_id,user_id,role,status,account_type
        ) VALUES (
            v_account,v_second_user,'agent','active','operator'
        ) RETURNING id INTO v_second_membership;

        INSERT INTO public.commercial_agents(
            operator_account_id,membership_id,display_name,status
        ) VALUES (
            v_account,v_second_membership,'Second Agent','active'
        ) RETURNING id INTO v_second_agent;

        INSERT INTO public.commercial_wallets(
            account_id,agent_id,wallet_type,available_cents
        ) VALUES (
            v_account,v_second_agent,'agent',0
        )
        ON CONFLICT DO NOTHING;

        PERFORM set_config(
            'request.jwt.claim.sub',v_second_user::text,true
        );

        v_second_report :=
            public.commercial_agent_dashboard_reporting(
                v_account,
                now() - interval '1 day',
                now() + interval '1 day',
                'UTC'
            );

        IF (v_second_report->>'revenue_cents')::bigint
            IS DISTINCT FROM 0::bigint
        OR (v_second_report->>'gross_profit_cents')::bigint
            IS DISTINCT FROM 0::bigint
        OR (v_second_report->>'total_transactions')::bigint
            IS DISTINCT FROM 0::bigint
        OR EXISTS (
            SELECT 1
            FROM public.commercial_transaction_history(
                v_account,50,NULL,NULL
            )
        ) THEN
            RAISE EXCEPTION 'cross-agent financial data exposed';
        END IF;

        RAISE NOTICE
            'PASS: Same-operator agent reporting isolation';

        -- Recovery records must remain wallet-scoped.
        IF EXISTS (
            SELECT 1
            FROM public.commercial_transactions t
            WHERE t.account_id = v_account
              AND t.wallet_id = v_agent_wallet
              AND public.commercial_get_sale_status(
                  v_account,t.request_id
              ) IS NOT NULL
              AND public.commercial_get_sale_status(
                  v_account,t.request_id
              ) <> 'null'::jsonb
        ) THEN
            RAISE EXCEPTION 'cross-agent recovery data exposed';
        END IF;

        RAISE NOTICE
            'PASS: Cross-agent recovery records inaccessible';

        IF public.commercial_get_pending_sale(v_account)
            IS NOT NULL
            AND public.commercial_get_pending_sale(v_account)
                <> 'null'::jsonb
        THEN
            RAISE EXCEPTION 'cross-agent pending sale exposed';
        END IF;

        RAISE NOTICE
            'PASS: Empty agent wallet has no pending recovery';


        FOR v_case IN 1..4 LOOP
            v_seller := CASE
                WHEN v_case = 1 THEN v_owner
                WHEN v_case = 2 THEN v_outsider
                WHEN v_case = 3 THEN NULL
                ELSE v_agent_user
            END;

            v_target := CASE
                WHEN v_case = 4 THEN v_other_account
                ELSE v_account
            END;

            PERFORM set_config(
                'request.jwt.claim.sub',
                COALESCE(v_seller::text,''),true
            );

            BEGIN
                PERFORM public.commercial_agent_dashboard_reporting(
                    v_target,
                    now() - interval '1 day',
                    now() + interval '1 day',
                    'UTC'
                );

                RAISE EXCEPTION 'unauthorized reporting accepted';

            EXCEPTION WHEN insufficient_privilege THEN
                NULL;
            END;
        END LOOP;

        RAISE NOTICE
            'PASS: Unauthorized agent reporting denied';

        PERFORM set_config(
            'request.jwt.claim.sub',v_agent_user::text,true
        );

        BEGIN
            PERFORM public.commercial_dashboard_reporting(
                v_account,
                now() - interval '1 day',
                now() + interval '1 day',
                'UTC'
            );

            RAISE EXCEPTION 'owner reporting exposed to agent';

        EXCEPTION WHEN insufficient_privilege THEN
            NULL;
        END;

        RAISE NOTICE
            'PASS: Owner financial reporting remains private';
    END;

    RAISE NOTICE 'PASS: B2B.07 accounting regression complete';

END;
$test$;

ROLLBACK;
