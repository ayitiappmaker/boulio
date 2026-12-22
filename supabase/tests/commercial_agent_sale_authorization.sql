BEGIN;

DO $test$
DECLARE
    v_owner uuid := gen_random_uuid();
    v_agent_user uuid := gen_random_uuid();
    v_outsider uuid := gen_random_uuid();
    v_account uuid := gen_random_uuid();
    v_other_account uuid := gen_random_uuid();
    v_wallet uuid := gen_random_uuid();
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
BEGIN
    IF current_database() <> 'b2b_h11_invite' THEN
        RAISE EXCEPTION 'isolated H11 database required';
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
          AND wallet_id = v_wallet
          AND purchase_cents = 150
          AND selling_cents = 250
          AND status = 'reserved'
    ) THEN
        RAISE EXCEPTION 'incorrect agent transaction attribution';
    END IF;

    RAISE NOTICE 'PASS: Agent reservation and seller attribution';

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_wallet
          AND available_cents = 4850
          AND reserved_cents = 150
          AND deficit_cents = 0
    ) THEN
        RAISE EXCEPTION 'incorrect wallet reservation';
    END IF;

    RAISE NOTICE 'PASS: Operator wallet reserved correctly';

    -- Repeat identical request.
    IF public.commercial_reserve_transaction(
        v_account,v_request,v_product,
        '+50912345678',150,250
    ) IS DISTINCT FROM v_transaction THEN
        RAISE EXCEPTION 'idempotency failure';
    END IF;

    IF (
        SELECT count(*) FROM public.commercial_credit_ledger
        WHERE wallet_id = v_wallet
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
        WHERE id = v_wallet
          AND available_cents = 4850
          AND reserved_cents = 150
          AND deficit_cents = 0
    ) OR (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE wallet_id = v_wallet
          AND entry_type = 'reserve'
    ) <> 1 THEN
        RAISE EXCEPTION 'preparation duplicated reservation';
    END IF;

    RAISE NOTICE 'PASS: Agent sale preparation without duplicate reservation';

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



END;
$test$;

ROLLBACK;
