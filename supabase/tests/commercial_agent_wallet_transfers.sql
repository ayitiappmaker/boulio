BEGIN;

DO $test$
DECLARE
    v_owner uuid := gen_random_uuid();
    v_agent_user uuid := gen_random_uuid();
    v_other_owner uuid := gen_random_uuid();
    v_operator uuid := gen_random_uuid();
    v_other_operator uuid := gen_random_uuid();
    v_membership uuid;
    v_agent uuid;
    v_business_wallet uuid;
    v_agent_wallet uuid;
    v_allocate uuid := gen_random_uuid();
    v_reclaim uuid := gen_random_uuid();
BEGIN
    IF current_database() <> 'b2b_agent_wallet_validation' THEN
        RAISE EXCEPTION 'isolated wallet test database required';
    END IF;

    INSERT INTO auth.users(id)
    VALUES (v_owner), (v_agent_user), (v_other_owner);

    INSERT INTO public.commercial_accounts(
        id, account_type, business_name, contact_email, status
    ) VALUES
        (v_operator, 'operator', 'Wallet Test Operator',
         'wallet-owner@example.invalid', 'active'),
        (v_other_operator, 'operator', 'Other Operator',
         'wallet-other@example.invalid', 'active');

    INSERT INTO public.commercial_memberships(
        account_id, user_id, role, status, account_type
    ) VALUES
        (v_operator, v_owner, 'owner', 'active', 'operator'),
        (v_other_operator, v_other_owner,
         'owner', 'active', 'operator');

    INSERT INTO public.commercial_memberships(
        account_id, user_id, role, status, account_type
    ) VALUES (
        v_operator, v_agent_user, 'agent', 'active', 'operator'
    ) RETURNING id INTO v_membership;

    INSERT INTO public.commercial_agents(
        operator_account_id, membership_id, display_name, status
    ) VALUES (
        v_operator, v_membership, 'Wallet Test Agent', 'active'
    ) RETURNING id INTO v_agent;

    v_business_wallet :=
        public.commercial_ensure_wallet(v_operator, NULL);

    v_agent_wallet :=
        public.commercial_ensure_wallet(v_operator, v_agent);

    -- Synthetic funding: $100.
    PERFORM public.commercial_apply_wallet_movement(
        v_business_wallet, gen_random_uuid(),
        'funding', 10000, 0, 0,
        'test_funding', 'wallet-test', v_owner
    );

    PERFORM set_config(
        'request.jwt.claim.sub', v_owner::text, true
    );

    SET LOCAL ROLE authenticated;

    -- Allocate $40.
    PERFORM public.commercial_transfer_agent_credit(
        v_operator, v_agent, v_allocate, 'allocate', 4000
    );

    -- Replay the same allocation.
    PERFORM public.commercial_transfer_agent_credit(
        v_operator, v_agent, v_allocate, 'allocate', 4000
    );

    RESET ROLE;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_business_wallet
          AND available_cents = 6000
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 4000
    ) THEN
        RAISE EXCEPTION 'allocation or replay balance mismatch';
    END IF;

    IF (
        SELECT count(*)
        FROM public.commercial_credit_ledger
        WHERE operation_id = v_allocate
    ) <> 2 THEN
        RAISE EXCEPTION 'incorrect allocation ledger count';
    END IF;

    RAISE NOTICE 'PASS: Allocation and idempotent replay';

    SET LOCAL ROLE authenticated;

    -- Reclaim $15.
    PERFORM public.commercial_transfer_agent_credit(
        v_operator, v_agent, v_reclaim, 'reclaim', 1500
    );

    RESET ROLE;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_business_wallet
          AND available_cents = 7500
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 2500
    ) THEN
        RAISE EXCEPTION 'reclamation balance mismatch';
    END IF;

    RAISE NOTICE 'PASS: Reclamation';

    SET LOCAL ROLE authenticated;

    -- Reject insufficient agent funds.
    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, gen_random_uuid(),
            'reclaim', 2501
        );
        RAISE EXCEPTION 'overspending permitted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'INSUFFICIENT_AVAILABLE_CREDIT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Insufficient funds rejected';

    -- Reject conflicting replay.
    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, v_allocate, 'allocate', 5000
        );
        RAISE EXCEPTION 'conflicting replay permitted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'FINANCIAL_IDEMPOTENCY_CONFLICT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Conflicting replay rejected';

    -- Reject agent-initiated transfers.
    PERFORM set_config(
        'request.jwt.claim.sub', v_agent_user::text, true
    );

    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, gen_random_uuid(),
            'allocate', 100
        );
        RAISE EXCEPTION 'agent transfer permitted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_ACCESS_DENIED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Agent transfer denied';

    -- Reject cross-operator access.
    PERFORM set_config(
        'request.jwt.claim.sub', v_other_owner::text, true
    );

    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, gen_random_uuid(),
            'reclaim', 100
        );
        RAISE EXCEPTION 'cross-operator transfer permitted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_ACCESS_DENIED' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Cross-operator access denied';

    RESET ROLE;

    IF (
        SELECT sum(available_cents)
        FROM public.commercial_wallets
        WHERE account_id = v_operator
    ) IS DISTINCT FROM 10000::numeric THEN
        RAISE EXCEPTION 'fund conservation failed';
    END IF;

    RAISE NOTICE 'PASS: Total funds preserved';

    -- Reserve $10 of the agent's $25 balance.
    PERFORM public.commercial_apply_wallet_movement(
        v_agent_wallet, gen_random_uuid(),
        'reserve', -1000, 1000, 0,
        'test_reserve', 'wallet-test', v_owner
    );

    PERFORM set_config(
        'request.jwt.claim.sub', v_owner::text, true
    );

    SET LOCAL ROLE authenticated;

    -- Only $15 remains available for reclamation.
    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, gen_random_uuid(),
            'reclaim', 1501
        );
        RAISE EXCEPTION 'reserved funds reclaimed';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'INSUFFICIENT_AVAILABLE_CREDIT' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Reserved funds protected';

    -- Suspend the agent.
    PERFORM public.commercial_set_agent_status(
        v_operator, v_agent, 'suspended'
    );

    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, gen_random_uuid(),
            'allocate', 100
        );
        RAISE EXCEPTION 'suspended agent allocation permitted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'COMMERCIAL_AGENT_UNAVAILABLE' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Suspended agent allocation denied';

    -- Reclaim the remaining $15 available.
    PERFORM public.commercial_transfer_agent_credit(
        v_operator, v_agent, gen_random_uuid(),
        'reclaim', 1500
    );

    RESET ROLE;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 0
          AND reserved_cents = 1000
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_business_wallet
          AND available_cents = 9000
    ) THEN
        RAISE EXCEPTION 'suspended reclamation mismatch';
    END IF;

    RAISE NOTICE 'PASS: Suspended agent reclamation';

    SET LOCAL ROLE authenticated;

    PERFORM public.commercial_set_agent_status(
        v_operator, v_agent, 'active'
    );

    RESET ROLE;

    -- Introduce a synthetic $5 agent deficit.
    PERFORM public.commercial_apply_wallet_movement(
        v_agent_wallet, gen_random_uuid(),
        'reversal', 0, 0, 500,
        'test_reversal', 'wallet-test', v_owner
    );

    SET LOCAL ROLE authenticated;

    -- Source debit must roll back if destination credit fails.
    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, gen_random_uuid(),
            'allocate', 1000
        );
        RAISE EXCEPTION 'allocation to deficit wallet permitted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'OUTSTANDING_WALLET_DEFICIT' THEN
            RAISE;
        END IF;
    END;

    RESET ROLE;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_business_wallet
          AND available_cents = 9000
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 0
          AND reserved_cents = 1000
          AND deficit_cents = 500
    ) THEN
        RAISE EXCEPTION 'failed transfer changed wallet balances';
    END IF;

    RAISE NOTICE 'PASS: Destination deficit protection';
    RAISE NOTICE 'PASS: Failed destination credit rolls back debit';


    SET LOCAL ROLE authenticated;

    BEGIN
        PERFORM public.commercial_transfer_agent_credit(
            v_operator, v_agent, gen_random_uuid(),
            'reclaim', 100
        );
        RAISE EXCEPTION 'transfer from deficit wallet permitted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'OUTSTANDING_WALLET_DEFICIT' THEN
            RAISE;
        END IF;
    END;

    RESET ROLE;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_business_wallet
          AND available_cents = 9000
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_wallets
        WHERE id = v_agent_wallet
          AND available_cents = 0
          AND reserved_cents = 1000
          AND deficit_cents = 500
    ) THEN
        RAISE EXCEPTION 'source deficit rejection changed balances';
    END IF;

    RAISE NOTICE 'PASS: Source deficit protection';

    RAISE NOTICE 'B2B_AGENT_WALLET_EDGE_REGRESSION=PASS';

    RAISE NOTICE 'B2B_AGENT_WALLET_BASIC_REGRESSION=PASS';
END;
$test$;

ROLLBACK;
