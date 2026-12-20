BEGIN;

-- Reconciliation remains available after sales shutdown, but only in the
-- supplier environment that belongs to this database.

CREATE FUNCTION public.commercial_recovery_environment()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
    SELECT CASE WHEN pg_catalog.current_database() = 'boulio_sandbox'
        THEN 'preproduction' ELSE 'production' END;
$$;

REVOKE ALL ON FUNCTION public.commercial_recovery_environment()
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commercial_recovery_environment()
TO service_role;

CREATE OR REPLACE FUNCTION public.commercial_settle_transaction(
    p_transaction_id uuid,
    p_outcome text,
    p_failure_code text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_account_id uuid;
    v_transaction public.commercial_transactions%ROWTYPE;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_reservation public.commercial_credit_ledger%ROWTYPE;

    v_settlement_id uuid;
    v_operation_id uuid;
    v_deficit_recovery bigint := 0;
    v_available_delta bigint := 0;
    v_entry_type text;
BEGIN
    IF p_transaction_id IS NULL
       OR p_outcome IS NULL
       OR p_outcome NOT IN ('completed', 'failed') THEN
        RAISE EXCEPTION 'INVALID_SETTLEMENT_REQUEST';
    END IF;

    IF (
        p_outcome = 'failed'
        AND NULLIF(trim(p_failure_code), '') IS NULL
    ) OR (
        p_outcome = 'completed'
        AND p_failure_code IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'INVALID_SETTLEMENT_FAILURE_CODE';
    END IF;

    SELECT account_id INTO v_account_id
    FROM public.commercial_transactions
    WHERE id = p_transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_TRANSACTION_NOT_FOUND';
    END IF;

    -- Serialize against reservations for the same account.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_sale:' || v_account_id::text,
            0
        )
    );

    -- Settlement remains possible for restricted accounts.
    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
    FOR UPDATE;

    SELECT * INTO STRICT v_transaction
    FROM public.commercial_transactions
    WHERE id = p_transaction_id
    FOR UPDATE;

    IF (pg_catalog.current_database() = 'boulio_sandbox'
        AND v_transaction.supplier_environment <> 'preproduction')
       OR (pg_catalog.current_database() <> 'boulio_sandbox'
        AND v_transaction.supplier_environment <> 'production')
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED';
    END IF;

    -- Matching terminal retries return the original ledger ID.
    IF v_transaction.status IN ('completed', 'failed') THEN
        IF v_transaction.status IS DISTINCT FROM p_outcome
           OR v_transaction.failure_code
               IS DISTINCT FROM p_failure_code THEN
            RAISE EXCEPTION 'SETTLEMENT_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_transaction.settlement_ledger_id;
    END IF;

    IF p_outcome = 'completed' THEN
        IF v_transaction.status NOT IN (
            'processing', 'unresolved'
        ) THEN
            RAISE EXCEPTION 'INVALID_CAPTURE_STATE';
        END IF;

        IF NULLIF(
            trim(v_transaction.supplier_transaction_id), ''
        ) IS NULL THEN
            RAISE EXCEPTION 'SUPPLIER_TRANSACTION_ID_REQUIRED';
        END IF;
    END IF;

    SELECT * INTO STRICT v_wallet
    FROM public.commercial_wallets
    WHERE id = v_transaction.wallet_id
    FOR UPDATE;

    IF v_wallet.account_id IS DISTINCT FROM v_account_id
       OR v_wallet.wallet_type <> 'business'
       OR v_wallet.currency <> 'USD' THEN
        RAISE EXCEPTION 'SETTLEMENT_WALLET_MISMATCH';
    END IF;

    SELECT * INTO STRICT v_reservation
    FROM public.commercial_credit_ledger
    WHERE id = v_transaction.reservation_ledger_id;

    -- Verify that this transaction owns its reservation.
    IF v_reservation.wallet_id
           IS DISTINCT FROM v_transaction.wallet_id
       OR v_reservation.operation_id
           IS DISTINCT FROM v_transaction.id
       OR v_reservation.entry_type <> 'reserve'
       OR v_reservation.reference_type <> 'commercial_transaction'
       OR v_reservation.reference_id
           IS DISTINCT FROM v_transaction.id::text
       OR v_reservation.available_delta_cents
           <> -v_transaction.purchase_cents
       OR v_reservation.reserved_delta_cents
           <> v_transaction.purchase_cents
       OR v_reservation.deficit_delta_cents <> 0 THEN
        RAISE EXCEPTION 'INVALID_TRANSACTION_RESERVATION';
    END IF;

    IF p_outcome = 'completed' THEN
        v_entry_type := 'capture';
    ELSE
        v_entry_type := 'release';

        -- Released credit must repay deficits first.
        v_deficit_recovery := LEAST(
            v_transaction.purchase_cents,
            v_wallet.deficit_cents
        );

        v_available_delta :=
            v_transaction.purchase_cents - v_deficit_recovery;
    END IF;

    -- Reservation and settlement require separate operation IDs.
    v_operation_id := pg_catalog.gen_random_uuid();

    v_settlement_id :=
        public.commercial_apply_wallet_movement(
            v_transaction.wallet_id,
            v_operation_id,
            v_entry_type,
            v_available_delta,
            -v_transaction.purchase_cents,
            -v_deficit_recovery,
            'commercial_transaction',
            v_transaction.id::text,
            NULL
        );

    UPDATE public.commercial_transactions
    SET status = p_outcome,
        settlement_ledger_id = v_settlement_id,
        failure_code = p_failure_code,
        completed_at = CASE
            WHEN p_outcome = 'completed'
            THEN pg_catalog.clock_timestamp()
            ELSE NULL
        END
    WHERE id = v_transaction.id;

    RETURN v_settlement_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.commercial_record_supplier_outcome(
    p_transaction_id uuid,
    p_external_reference uuid,
    p_supplier_transaction_id text,
    p_outcome text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_account_id uuid;
    v_transaction public.commercial_transactions%ROWTYPE;
    v_failure_code text;
BEGIN
    IF p_transaction_id IS NULL
       OR p_external_reference IS NULL
       OR NULLIF(trim(p_supplier_transaction_id), '') IS NULL
       OR p_outcome IS NULL
       OR p_outcome NOT IN ('completed', 'failed')
    THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_OUTCOME';
    END IF;

    SELECT account_id
    INTO v_account_id
    FROM public.commercial_transactions
    WHERE id = p_transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_TRANSACTION_NOT_FOUND';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_sale:' || v_account_id::text,
            0
        )
    );

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
    FOR UPDATE;

    SELECT *
    INTO STRICT v_transaction
    FROM public.commercial_transactions
    WHERE id = p_transaction_id
    FOR UPDATE;

    IF (pg_catalog.current_database() = 'boulio_sandbox'
        AND v_transaction.supplier_environment <> 'preproduction')
       OR (pg_catalog.current_database() <> 'boulio_sandbox'
        AND v_transaction.supplier_environment <> 'production')
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED';
    END IF;

    IF v_transaction.supplier <> 'dtone'
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED';
    END IF;

    IF v_transaction.supplier_external_reference
       IS DISTINCT FROM p_external_reference
    THEN
        RAISE EXCEPTION 'SUPPLIER_REFERENCE_MISMATCH';
    END IF;

    IF v_transaction.supplier_transaction_id IS NOT NULL
       AND v_transaction.supplier_transaction_id
           IS DISTINCT FROM trim(p_supplier_transaction_id)
    THEN
        RAISE EXCEPTION 'SUPPLIER_TRANSACTION_ID_MISMATCH';
    END IF;

    v_failure_code := CASE
        WHEN p_outcome = 'failed'
        THEN 'SUPPLIER_REJECTED'
        ELSE NULL
    END;

    IF v_transaction.status IN ('completed', 'failed') THEN
        IF v_transaction.status IS DISTINCT FROM p_outcome
           OR v_transaction.supplier_transaction_id
              IS DISTINCT FROM trim(p_supplier_transaction_id)
           OR v_transaction.failure_code
              IS DISTINCT FROM v_failure_code
        THEN
            RAISE EXCEPTION 'SUPPLIER_OUTCOME_CONFLICT';
        END IF;

        RETURN v_transaction.settlement_ledger_id;
    END IF;

    IF v_transaction.status NOT IN (
        'processing', 'unresolved'
    ) THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_OUTCOME_STATE';
    END IF;

    UPDATE public.commercial_transactions
    SET supplier_transaction_id =
        trim(p_supplier_transaction_id)
    WHERE id = p_transaction_id;

    RETURN public.commercial_settle_transaction(
        p_transaction_id,
        p_outcome,
        v_failure_code
    );
END;
$function$;

COMMIT;
