BEGIN;

CREATE FUNCTION public.commercial_record_supplier_outcome(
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
    IF pg_catalog.current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'COMMERCIAL_SALES_NOT_ENABLED';
    END IF;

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

    IF v_transaction.supplier <> 'dtone'
       OR v_transaction.supplier_environment <> 'preproduction'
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

REVOKE ALL ON FUNCTION
    public.commercial_record_supplier_outcome(
        uuid, uuid, text, text
    )
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION
    public.commercial_record_supplier_outcome(
        uuid, uuid, text, text
    )
IS 'Private sandbox-only supplier outcome recording and atomic financial settlement. Requires independently verified supplier evidence.';

COMMIT;
