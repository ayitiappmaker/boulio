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
    SET sales_enabled = true,
        supplier_submission_enabled = true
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
        1,0,'[{}]'::jsonb,now()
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
        'production',v_product,'fixed_price',1.50,true
    );

    INSERT INTO public.commercial_account_pricing_rules(
        account_id,supplier_environment,supplier_product_id,
        pricing_scope,pricing_method,pricing_value,active
    ) VALUES (
        v_account,'production',v_product,
        'customer_sale','fixed_price',2.50,true
    );

    -- Reactivate agent.
    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    PERFORM public.commercial_set_agent_status(
        v_account,v_agent,'active'
    );

    -- Preserve original economics under agent-specific pricing.
    INSERT INTO public.commercial_account_pricing_rules(
        account_id,supplier_environment,supplier_product_id,
        agent_id,pricing_scope,pricing_method,pricing_value,active
    ) VALUES
        (
            v_account,'production',v_product,v_agent,
            'agent_purchase','fixed_price',1.50,true
        ),
        (
            v_account,'production',v_product,v_agent,
            'agent_customer_sale','fixed_price',2.50,true
        );

    -- Unfunded agent must not use operator credit.
    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    BEGIN
        PERFORM public.commercial_reserve_transaction(
            v_account,gen_random_uuid(),v_product,
            '+50912345678',150,250
        );

        RAISE EXCEPTION 'unfunded agent sale accepted';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'COMMERCIAL_WALLET_NOT_FOUND' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Agent without wallet cannot sell';

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    -- Allocate insufficient credit.
    PERFORM public.commercial_transfer_agent_credit(
        v_account,v_agent,gen_random_uuid(),
        'allocate',100
    );

    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    BEGIN
        PERFORM public.commercial_reserve_transaction(
            v_account,gen_random_uuid(),v_product,
            '+50912345678',150,250
        );

        RAISE EXCEPTION 'insufficient agent credit accepted';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'INSUFFICIENT_AVAILABLE_CREDIT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Insufficient agent credit rejected';

    IF EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE account_id = v_account
    ) OR NOT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 4900
          AND reserved_cents = 0
    ) OR NOT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = v_account
          AND agent_id = v_agent
          AND available_cents = 100
          AND reserved_cents = 0
    ) THEN
        RAISE EXCEPTION 'rejected sale mutated financial state';
    END IF;

    RAISE NOTICE 'PASS: Rejected sales caused no financial mutation';

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    PERFORM public.commercial_transfer_agent_credit(
        v_account,v_agent,gen_random_uuid(),
        'reclaim',100
    );

    -- Allocate $20 from operator to agent.
    PERFORM public.commercial_transfer_agent_credit(
        v_account,v_agent,gen_random_uuid(),
        'allocate',2000
    );

    SELECT id INTO STRICT v_agent_wallet
    FROM public.commercial_wallets
    WHERE account_id = v_account
      AND agent_id = v_agent
      AND wallet_type = 'agent';

    -- Validate successful reservation.
    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    v_transaction := public.commercial_reserve_transaction(
        v_account,v_request,v_product,
        '+50912345678',150,250
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_transactions
        WHERE id = v_transaction
          AND account_id = v_account
          AND created_by = v_agent_user
          AND wallet_id = v_agent_wallet
          AND purchase_cents = 150
          AND selling_cents = 250
          AND status = 'reserved'
    ) THEN
        RAISE EXCEPTION 'incorrect agent transaction attribution';
    END IF;

    RAISE NOTICE 'PASS: Agent reservation and seller attribution';

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1850
          AND reserved_cents = 150
          AND deficit_cents = 0
    ) THEN
        RAISE EXCEPTION 'incorrect wallet reservation';
    END IF;

    RAISE NOTICE 'PASS: Agent wallet reserved correctly';

    -- Agent sees own available and reserved funds.
    v_balance :=
        public.commercial_get_wallet_balance(v_account);

    IF (v_balance->>'available_cents')::bigint
            IS DISTINCT FROM 1850::bigint
       OR (v_balance->>'reserved_cents')::bigint
            IS DISTINCT FROM 150::bigint
       OR (v_balance->>'deficit_cents')::bigint
            IS DISTINCT FROM 0::bigint
    THEN
        RAISE EXCEPTION 'incorrect agent wallet response: %',v_balance;
    END IF;

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    v_balance :=
        public.commercial_get_wallet_balance(v_account);

    IF (v_balance->>'available_cents')::bigint
            IS DISTINCT FROM 3000::bigint
       OR (v_balance->>'reserved_cents')::bigint
            IS DISTINCT FROM 0::bigint
    THEN
        RAISE EXCEPTION 'owner wallet regression: %',v_balance;
    END IF;

    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    RAISE NOTICE 'PASS: Agent credit updated after reservation';
    RAISE NOTICE 'PASS: Agent reserved funds visible';
    RAISE NOTICE 'PASS: Operator balance unaffected';


    -- Repeat identical request.
    IF public.commercial_reserve_transaction(
        v_account,v_request,v_product,
        '+50912345678',150,250
    ) IS DISTINCT FROM v_transaction THEN
        RAISE EXCEPTION 'idempotency failure';
    END IF;

    IF (
        SELECT count(*) FROM public.commercial_credit_ledger
        WHERE wallet_id = v_agent_wallet
          AND entry_type = 'reserve'
    ) <> 1 THEN
        RAISE EXCEPTION 'duplicate reservation ledger';
    END IF;

    RAISE NOTICE 'PASS: Duplicate reservation prevented';

    -- Owner cannot reuse another seller's request.
    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    BEGIN
        PERFORM public.commercial_reserve_transaction(
            v_account,v_request,v_product,
            '+50912345678',150,250
        );
        RAISE EXCEPTION 'seller identity conflict accepted';
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
        IF v_error <> 'TRANSACTION_IDEMPOTENCY_CONFLICT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Seller identity protected';

    -- Complete preparation through the service RPC.
    PERFORM public.commercial_prepare_sale(
        v_agent_user,v_account,v_request,v_product,
        '+50912345678',150,250,
        'Digicel',true,'production'
    );

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_transactions
        WHERE id = v_transaction
          AND created_by = v_agent_user
          AND status = 'processing'
    ) THEN
        RAISE EXCEPTION 'agent sale preparation failed';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1850
          AND reserved_cents = 150
          AND deficit_cents = 0
    ) OR (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE wallet_id = v_agent_wallet
          AND entry_type = 'reserve'
    ) <> 1 THEN
        RAISE EXCEPTION 'preparation duplicated reservation';
    END IF;

    RAISE NOTICE 'PASS: Agent sale preparation without duplicate reservation';

    -- Simulate supplier confirmation for the synthetic sale.
    UPDATE public.commercial_transactions
    SET supplier_transaction_id = 'synthetic-' || v_transaction::text
    WHERE id = v_transaction;

    PERFORM public.commercial_settle_transaction(
        v_transaction,'completed',NULL
    );

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1850
          AND reserved_cents = 0
    ) OR NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions t
        JOIN public.commercial_credit_ledger l
          ON l.id = t.settlement_ledger_id
        WHERE t.id = v_transaction
          AND t.status = 'completed'
          AND l.wallet_id = v_agent_wallet
          AND l.entry_type = 'capture'
          AND l.reserved_delta_cents = -150
    ) THEN
        RAISE EXCEPTION 'agent capture isolation failed';
    END IF;

    RAISE NOTICE 'PASS: Agent settlement captured original wallet';

    PERFORM public.commercial_settle_transaction(
        v_transaction,'completed',NULL
    );

    IF (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE wallet_id = v_agent_wallet
          AND entry_type = 'capture'
    ) <> 1 THEN
        RAISE EXCEPTION 'duplicate agent capture';
    END IF;

    RAISE NOTICE 'PASS: Agent capture idempotency preserved';

    -- Reserve another sale for failure testing.
    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    v_transaction := public.commercial_reserve_transaction(
        v_account,gen_random_uuid(),v_product,
        '+50912345678',150,250
    );

    -- Suspend agent before settling the outstanding reservation.
    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    PERFORM public.commercial_set_agent_status(
        v_account,v_agent,'suspended'
    );

    UPDATE public.commercial_transactions
    SET supplier_transaction_id = 'synthetic-' || v_transaction::text
    WHERE id = v_transaction;

    PERFORM public.commercial_settle_transaction(
        v_transaction,'failed','SUPPLIER_REJECTED'
    );

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 1850
          AND reserved_cents = 0
    ) OR NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions t
        JOIN public.commercial_credit_ledger l
          ON l.id = t.settlement_ledger_id
        WHERE t.id = v_transaction
          AND t.status = 'failed'
          AND l.wallet_id = v_agent_wallet
          AND l.entry_type = 'release'
          AND l.available_delta_cents = 150
    ) THEN
        RAISE EXCEPTION 'agent release isolation failed';
    END IF;

    RAISE NOTICE 'PASS: Failed sale released original agent funds';
    RAISE NOTICE 'PASS: Settlement permitted after agent suspension';

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 3000
          AND reserved_cents = 0
          AND deficit_cents = 0
    ) THEN
        RAISE EXCEPTION 'settlement affected operator wallet';
    END IF;

    RAISE NOTICE 'PASS: Operator unaffected by agent settlement';

    PERFORM public.commercial_set_agent_status(
        v_account,v_agent,'active'
    );

    -- Validate agent reprocessing against original wallet.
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

        v_retry_result := public.commercial_prepare_reprocessing(
            v_owner,v_transaction,v_retry_request,
            'Synthetic reprocessing validation',
            v_supplier_id,v_external_reference
        );

        v_replacement_id :=
            (v_retry_result->>'transaction_id')::uuid;

        IF NOT EXISTS (
            SELECT 1
            FROM public.commercial_transactions
            WHERE id = v_replacement_id
              AND wallet_id = v_agent_wallet
              AND status = 'processing'
        ) OR NOT EXISTS (
            SELECT 1
            FROM public.commercial_wallets
            WHERE id = v_agent_wallet
              AND available_cents = 1700
              AND reserved_cents = 150
        ) THEN
            RAISE EXCEPTION 'agent reprocessing isolation failed';
        END IF;

        RAISE NOTICE 'PASS: Reprocessing reserved original agent wallet';

        v_replay_result := public.commercial_prepare_reprocessing(
            v_owner,v_transaction,v_retry_request,
            'Synthetic reprocessing validation',
            v_supplier_id,v_external_reference
        );

        IF (v_replay_result->>'transaction_id')::uuid
                IS DISTINCT FROM v_replacement_id
           OR (v_replay_result->>'idempotent')::boolean
                IS DISTINCT FROM true
           OR (v_replay_result->>'submission_authorized')::boolean
                IS DISTINCT FROM false
           OR NOT EXISTS (
                SELECT 1
                FROM public.commercial_wallets
                WHERE id = v_agent_wallet
                  AND available_cents = 1700
                  AND reserved_cents = 150
           )
        THEN
            RAISE EXCEPTION 'reprocessing replay failed';
        END IF;

        RAISE NOTICE 'PASS: Reprocessing replay prevented duplicate reservation';

        PERFORM public.commercial_settle_transaction(
            v_replacement_id,'failed','SYNTHETIC_TEST_FAILURE'
        );

        IF NOT EXISTS (
            SELECT 1
            FROM public.commercial_wallets
            WHERE id = v_agent_wallet
              AND available_cents = 1850
              AND reserved_cents = 0
        ) OR NOT EXISTS (
            SELECT 1
            FROM public.commercial_wallets
            WHERE id = v_wallet
              AND available_cents = 3000
              AND reserved_cents = 0
        ) THEN
            RAISE EXCEPTION 'reprocessing settlement isolation failed';
        END IF;

        RAISE NOTICE 'PASS: Reprocessing release restored agent credit';
        RAISE NOTICE 'PASS: Reprocessing preserved operator balance';
    END;

    -- Existing owner sale workflow must remain functional.
    INSERT INTO public.commercial_wallets(
        account_id,wallet_type,available_cents
    ) VALUES (
        v_other_account,'business',5000
    );

    INSERT INTO public.commercial_account_pricing_rules(
        account_id,supplier_environment,supplier_product_id,
        pricing_scope,pricing_method,pricing_value,active
    ) VALUES (
        v_other_account,'production',v_product,
        'customer_sale','fixed_price',2.50,true
    );

    v_request := gen_random_uuid();

    PERFORM public.commercial_prepare_sale(
        v_outsider,v_other_account,v_request,v_product,
        '+50912345678',150,250,
        'Digicel',true,'production'
    );

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_transactions t
        JOIN public.commercial_wallets w
          ON w.id = t.wallet_id
        WHERE t.account_id = v_other_account
          AND t.request_id = v_request
          AND t.created_by = v_outsider
          AND t.status = 'processing'
          AND w.account_id = v_other_account
          AND w.available_cents = 4850
          AND w.reserved_cents = 150
          AND w.deficit_cents = 0
    ) THEN
        RAISE EXCEPTION 'owner sale regression';
    END IF;

    RAISE NOTICE 'PASS: Existing owner sale workflow preserved';

    -- Simulate a restricted business wallet.
    UPDATE public.commercial_wallets
    SET deficit_cents = 100
    WHERE id = v_wallet;

    PERFORM set_config(
        'request.jwt.claim.sub',v_owner::text,true
    );

    v_balance :=
        public.commercial_get_wallet_balance(v_account);

    IF (v_balance->>'deficit_cents')::bigint
            IS DISTINCT FROM 100::bigint
       OR (v_balance->>'spending_restricted')::boolean
            IS DISTINCT FROM true
    THEN
        RAISE EXCEPTION 'owner deficit visibility failed';
    END IF;

    RAISE NOTICE 'PASS: Owner deficit visibility preserved';

    PERFORM set_config(
        'request.jwt.claim.sub',v_agent_user::text,true
    );

    v_balance :=
        public.commercial_get_wallet_balance(v_account);

    IF (v_balance->>'deficit_cents')::bigint
            IS DISTINCT FROM 0::bigint
       OR (v_balance->>'spending_restricted')::boolean
            IS DISTINCT FROM true
       OR (v_balance->>'can_fund')::boolean
            IS DISTINCT FROM false
    THEN
        RAISE EXCEPTION 'agent deficit privacy failed';
    END IF;

    RAISE NOTICE 'PASS: Agent deficit masked and restriction visible';

    BEGIN
        PERFORM public.commercial_prepare_sale(
            v_agent_user,v_account,gen_random_uuid(),
            v_product,'+50912345678',
            150,250,'Digicel',true,'production'
        );

        RAISE EXCEPTION 'restricted agent sale accepted';

    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'OUTSTANDING_BUSINESS_DEFICIT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Restricted agent sale blocked';

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 3000
          AND reserved_cents = 0
          AND deficit_cents = 100
    ) OR (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE wallet_id = v_wallet
          AND entry_type = 'reserve'
    ) <> 0 THEN
        RAISE EXCEPTION 'restricted sale mutated wallet';
    END IF;

    RAISE NOTICE 'PASS: Restricted sale caused no financial mutation';




END;
$test$;

ROLLBACK;
