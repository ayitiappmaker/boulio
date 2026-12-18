BEGIN;

CREATE FUNCTION public.commercial_claim_transaction(
    p_transaction_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_account_id uuid;
    v_claimed_id uuid;
BEGIN
    IF pg_catalog.current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'COMMERCIAL_SALES_NOT_ENABLED';
    END IF;

    IF p_transaction_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_TRANSACTION_ID';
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

    PERFORM public.commercial_assert_spending_allowed(
        v_account_id
    );

    UPDATE public.commercial_transactions
    SET status = 'processing'
    WHERE id = p_transaction_id
      AND status = 'reserved'
      AND supplier = 'dtone'
      AND supplier_environment = 'preproduction'
      AND supplier_transaction_id IS NULL
      AND settlement_ledger_id IS NULL
    RETURNING id INTO v_claimed_id;

    RETURN v_claimed_id IS NOT NULL;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_claim_transaction(uuid)
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION
    public.commercial_claim_transaction(uuid)
IS 'Private sandbox-only atomic first-submission claim. Never authorizes a second supplier submission.';

COMMIT;
