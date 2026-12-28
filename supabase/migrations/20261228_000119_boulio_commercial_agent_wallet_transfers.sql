BEGIN;

-- B2B.01B: Controlled agent wallet transfers.

CREATE OR REPLACE FUNCTION public.commercial_apply_wallet_movement(
    p_wallet_id uuid,
    p_operation_id uuid,
    p_entry_type text,
    p_available_delta bigint,
    p_reserved_delta bigint,
    p_deficit_delta bigint,
    p_reference_type text,
    p_reference_id text,
    p_actor_user_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_wallet public.commercial_wallets%ROWTYPE;
    v_existing public.commercial_credit_ledger%ROWTYPE;
    v_entry_id uuid;
    v_available bigint;
    v_reserved bigint;
    v_deficit bigint;
    v_account_id uuid;
BEGIN
    IF p_wallet_id IS NULL
        OR p_operation_id IS NULL
        OR p_entry_type IS NULL
        OR p_available_delta IS NULL
        OR p_reserved_delta IS NULL
        OR p_deficit_delta IS NULL
        OR NULLIF(trim(p_reference_type), '') IS NULL
        OR NULLIF(trim(p_reference_id), '') IS NULL
    THEN
        RAISE EXCEPTION 'INVALID_FINANCIAL_OPERATION';
    END IF;

    -- Serialize financial movements for this wallet.

    IF p_entry_type = 'reserve' THEN
        SELECT account_id
        INTO v_account_id
        FROM public.commercial_wallets
        WHERE id = p_wallet_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
        END IF;

        PERFORM public.commercial_assert_spending_allowed(
            v_account_id
        );
    END IF;

    SELECT *
    INTO v_wallet
    FROM public.commercial_wallets
    WHERE id = p_wallet_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
    END IF;

    -- Idempotent replay must match the original operation.

    SELECT *
    INTO v_existing
    FROM public.commercial_credit_ledger
    WHERE wallet_id = p_wallet_id
      AND operation_id = p_operation_id;

    IF FOUND THEN
        IF v_existing.entry_type
                IS DISTINCT FROM p_entry_type
            OR v_existing.available_delta_cents
                IS DISTINCT FROM p_available_delta
            OR v_existing.reserved_delta_cents
                IS DISTINCT FROM p_reserved_delta
            OR v_existing.deficit_delta_cents
                IS DISTINCT FROM p_deficit_delta
            OR v_existing.reference_type
                IS DISTINCT FROM p_reference_type
            OR v_existing.reference_id
                IS DISTINCT FROM p_reference_id
            OR v_existing.actor_user_id
                IS DISTINCT FROM p_actor_user_id
        THEN
            RAISE EXCEPTION 'FINANCIAL_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_existing.id;
    END IF;

    -- Restrict permitted movement patterns.

    CASE p_entry_type

        WHEN 'reversal' THEN
            IF p_available_delta > 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta < 0
                OR (
                    p_available_delta = 0
                    AND p_deficit_delta = 0
                )
            THEN
                RAISE EXCEPTION 'INVALID_REVERSAL_MOVEMENT';
            END IF;

        WHEN 'funding' THEN
            IF p_available_delta < 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta > 0
                OR (
                    p_available_delta = 0
                    AND p_deficit_delta = 0
                )
            THEN
                RAISE EXCEPTION 'INVALID_FUNDING_MOVEMENT';
            END IF;

        WHEN 'reserve' THEN
            IF p_available_delta >= 0
                OR p_reserved_delta <= 0
                OR p_available_delta::numeric
                    + p_reserved_delta::numeric <> 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_RESERVE_MOVEMENT';
            END IF;

            IF v_wallet.deficit_cents > 0 THEN
                RAISE EXCEPTION 'OUTSTANDING_WALLET_DEFICIT';
            END IF;

        WHEN 'capture' THEN
            IF p_available_delta <> 0
                OR p_reserved_delta >= 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_CAPTURE_MOVEMENT';
            END IF;

        WHEN 'release' THEN
            IF p_available_delta < 0
                OR p_reserved_delta >= 0
                OR p_deficit_delta > 0
                OR p_available_delta::numeric
                    + p_reserved_delta::numeric
                    - p_deficit_delta::numeric <> 0
            THEN
                RAISE EXCEPTION 'INVALID_RELEASE_MOVEMENT';
            END IF;

        WHEN 'transfer_out' THEN
            IF p_available_delta >= 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_TRANSFER_OUT_MOVEMENT';
            END IF;

            IF v_wallet.deficit_cents > 0 THEN
                RAISE EXCEPTION 'OUTSTANDING_WALLET_DEFICIT';
            END IF;

        WHEN 'transfer_in' THEN
            IF p_available_delta <= 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_TRANSFER_IN_MOVEMENT';
            END IF;

            IF v_wallet.deficit_cents > 0 THEN
                RAISE EXCEPTION 'OUTSTANDING_WALLET_DEFICIT';
            END IF;

        ELSE
            RAISE EXCEPTION 'FINANCIAL_OPERATION_NOT_ENABLED';

    END CASE;

    v_available :=
        v_wallet.available_cents + p_available_delta;

    v_reserved :=
        v_wallet.reserved_cents + p_reserved_delta;

    v_deficit :=
        v_wallet.deficit_cents + p_deficit_delta;

    IF v_available < 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_AVAILABLE_CREDIT';
    END IF;

    IF v_reserved < 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_RESERVED_CREDIT';
    END IF;

    IF v_deficit < 0 THEN
        RAISE EXCEPTION 'INVALID_DEFICIT_BALANCE';
    END IF;

    IF v_deficit > 0 AND v_available > 0 THEN
        RAISE EXCEPTION 'DEFICIT_SETTLEMENT_REQUIRED';
    END IF;

    -- Balance and ledger updates are atomic.

    UPDATE public.commercial_wallets
    SET available_cents = v_available,
        reserved_cents = v_reserved,
        deficit_cents = v_deficit,
        updated_at = now()
    WHERE id = p_wallet_id;

    INSERT INTO public.commercial_credit_ledger (
        wallet_id,
        operation_id,
        entry_type,
        available_delta_cents,
        reserved_delta_cents,
        deficit_delta_cents,
        available_after_cents,
        reserved_after_cents,
        deficit_after_cents,
        reference_type,
        reference_id,
        actor_user_id
    )
    VALUES (
        p_wallet_id,
        p_operation_id,
        p_entry_type,
        p_available_delta,
        p_reserved_delta,
        p_deficit_delta,
        v_available,
        v_reserved,
        v_deficit,
        p_reference_type,
        p_reference_id,
        p_actor_user_id
    )
    RETURNING id INTO v_entry_id;

    RETURN v_entry_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_apply_wallet_movement(
        uuid, uuid, text, bigint, bigint, bigint,
        text, text, uuid
    )
FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.commercial_transfer_agent_credit(
    p_account_id uuid,
    p_agent_id uuid,
    p_operation_id uuid,
    p_direction text,
    p_amount_cents bigint
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor uuid := auth.uid();
    v_business_wallet uuid;
    v_agent_wallet uuid;
    v_source uuid;
    v_destination uuid;
    v_reference text;
    v_agent_status text;
    v_membership_status text;
BEGIN
    IF v_actor IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF p_account_id IS NULL
        OR p_agent_id IS NULL
        OR p_operation_id IS NULL
        OR p_amount_cents IS NULL
        OR p_amount_cents <= 0
        OR p_direction IS NULL
        OR p_direction NOT IN ('allocate', 'reclaim')
    THEN
        RAISE EXCEPTION 'INVALID_AGENT_TRANSFER';
    END IF;

    IF NOT public.commercial_has_access(p_account_id, true)
    THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND account_type = 'operator'
      AND status = 'active'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'OPERATOR_ACCOUNT_REQUIRED';
    END IF;

    PERFORM 1
    FROM public.commercial_memberships
    WHERE account_id = p_account_id
      AND user_id = v_actor
      AND role = 'owner'
      AND status = 'active'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    -- Serialize requests sharing the same operation ID.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial-agent-transfer:' || p_operation_id::text,
            0
        )
    );

    SELECT a.status, m.status
    INTO v_agent_status, v_membership_status
    FROM public.commercial_agents a
    JOIN public.commercial_memberships m
      ON m.id = a.membership_id
     AND m.account_id = a.operator_account_id
    WHERE a.id = p_agent_id
      AND a.operator_account_id = p_account_id
      AND m.role = 'agent'
    FOR SHARE OF a, m;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE';
    END IF;

    v_reference :=
        p_account_id::text || ':' ||
        p_agent_id::text || ':' ||
        p_direction;

    -- Reject reuse of an operation ID for a different transfer.
    IF EXISTS (
        SELECT 1
        FROM public.commercial_credit_ledger
        WHERE operation_id = p_operation_id
          AND (
              reference_type <> 'agent_wallet_transfer'
              OR reference_id <> v_reference
              OR actor_user_id IS DISTINCT FROM v_actor
              OR abs(available_delta_cents) <> p_amount_cents
          )
    ) THEN
        RAISE EXCEPTION 'FINANCIAL_IDEMPOTENCY_CONFLICT';
    END IF;

    v_business_wallet :=
        public.commercial_ensure_wallet(p_account_id, NULL);

    IF p_direction = 'allocate' THEN
        IF v_agent_status <> 'active'
            OR v_membership_status <> 'active'
        THEN
            RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE';
        END IF;

        v_agent_wallet :=
            public.commercial_ensure_wallet(
                p_account_id, p_agent_id
            );

        v_source := v_business_wallet;
        v_destination := v_agent_wallet;
    ELSE
        SELECT id
        INTO v_agent_wallet
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND agent_id = p_agent_id
          AND wallet_type = 'agent';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
        END IF;

        v_source := v_agent_wallet;
        v_destination := v_business_wallet;
    END IF;

    -- Lock both wallets in a consistent order.
    PERFORM id
    FROM public.commercial_wallets
    WHERE id IN (v_source, v_destination)
    ORDER BY id
    FOR UPDATE;

    PERFORM public.commercial_apply_wallet_movement(
        v_source,
        p_operation_id,
        'transfer_out',
        -p_amount_cents,
        0,
        0,
        'agent_wallet_transfer',
        v_reference,
        v_actor
    );

    PERFORM public.commercial_apply_wallet_movement(
        v_destination,
        p_operation_id,
        'transfer_in',
        p_amount_cents,
        0,
        0,
        'agent_wallet_transfer',
        v_reference,
        v_actor
    );

    RETURN p_operation_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_transfer_agent_credit(
        uuid, uuid, uuid, text, bigint
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_transfer_agent_credit(
        uuid, uuid, uuid, text, bigint
    )
TO authenticated;

COMMIT;
