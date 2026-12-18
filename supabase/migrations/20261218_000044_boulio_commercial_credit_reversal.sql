BEGIN;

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

COMMIT;
