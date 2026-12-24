BEGIN;

CREATE FUNCTION public.commercial_prepare_reprocessing(
    p_admin_user_id uuid,
    p_original_transaction_id uuid,
    p_request_id uuid,
    p_reason text,
    p_verified_supplier_transaction_id text,
    p_verified_external_reference uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_account_id uuid;
    v_original public.commercial_transactions%ROWTYPE;
    v_replacement public.commercial_transactions%ROWTYPE;
    v_link public.commercial_transaction_reprocessings%ROWTYPE;
    v_replacement_id uuid;
    v_environment text;
BEGIN
    IF p_admin_user_id IS NULL
       OR p_original_transaction_id IS NULL
       OR p_request_id IS NULL
       OR p_reason IS NULL
       OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 1000
       OR p_verified_supplier_transaction_id IS NULL
       OR p_verified_external_reference IS NULL
    THEN
        RAISE EXCEPTION 'INVALID_REPROCESSING_REQUEST';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM auth.users
        WHERE id = p_admin_user_id
    ) THEN
        RAISE EXCEPTION 'INVALID_ADMIN_ACTOR';
    END IF;

    SELECT account_id
    INTO v_account_id
    FROM public.commercial_transactions
    WHERE id = p_original_transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_TRANSACTION_NOT_FOUND';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_sale:' || v_account_id::text,
            0
        )
    );

    SELECT *
    INTO v_original
    FROM public.commercial_transactions
    WHERE id = p_original_transaction_id
      AND account_id = v_account_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_original.status <> 'failed'
       OR v_original.supplier <> 'dtone'
       OR v_original.failure_code
           IS DISTINCT FROM 'SUPPLIER_REJECTED'
       OR v_original.supplier_transaction_id
           IS DISTINCT FROM p_verified_supplier_transaction_id
       OR v_original.supplier_external_reference
           IS DISTINCT FROM p_verified_external_reference
    THEN
        RAISE EXCEPTION 'REPROCESSING_NOT_ELIGIBLE';
    END IF;

    SELECT *
    INTO v_link
    FROM public.commercial_transaction_reprocessings
    WHERE original_transaction_id = p_original_transaction_id;

    IF FOUND THEN
        SELECT *
        INTO STRICT v_replacement
        FROM public.commercial_transactions
        WHERE id = v_link.replacement_transaction_id;

        IF v_replacement.account_id
               IS DISTINCT FROM v_account_id
           OR v_replacement.request_id
               IS DISTINCT FROM p_request_id
           OR v_link.administrator_id
               IS DISTINCT FROM p_admin_user_id
           OR v_link.reason
               IS DISTINCT FROM btrim(p_reason)
        THEN
            RAISE EXCEPTION 'REPLACEMENT_ALREADY_EXISTS';
        END IF;

        RETURN jsonb_build_object(
            'transaction_id', v_replacement.id,
            'original_transaction_id', v_original.id,
            'status', v_replacement.status,
            'submission_authorized', false,
            'idempotent', true
        );
    END IF;

    -- Prevent automatic replacement chains.
    IF EXISTS (
        SELECT 1
        FROM public.commercial_transaction_reprocessings
        WHERE replacement_transaction_id = v_original.id
    ) THEN
        RAISE EXCEPTION 'REPROCESSING_CHAIN_NOT_ALLOWED';
    END IF;

    v_environment := public.commercial_sale_environment();

    IF v_original.supplier_environment
           IS DISTINCT FROM v_environment
    THEN
        RAISE EXCEPTION 'SUPPLIER_ENVIRONMENT_MISMATCH';
    END IF;

    v_replacement_id :=
        public.commercial_reserve_transaction_internal(
            v_account_id,
            p_request_id,
            v_original.product_id,
            v_original.recipient_phone,
            v_original.purchase_cents,
            v_original.selling_cents,
            p_admin_user_id,
            v_original.id
        );

    INSERT INTO public.commercial_transaction_reprocessings (
        original_transaction_id,
        replacement_transaction_id,
        administrator_id,
        reason
    )
    VALUES (
        v_original.id,
        v_replacement_id,
        p_admin_user_id,
        btrim(p_reason)
    );

    IF public.commercial_claim_transaction(
        v_replacement_id
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'REPLACEMENT_CLAIM_FAILED';
    END IF;

    SELECT *
    INTO STRICT v_replacement
    FROM public.commercial_transactions
    WHERE id = v_replacement_id;

    RETURN jsonb_build_object(
        'transaction_id', v_replacement.id,
        'original_transaction_id', v_original.id,
        'status', v_replacement.status,
        'supplier_environment',
            v_replacement.supplier_environment,
        'supplier_product_id',
            v_replacement.supplier_product_id,
        'supplier_external_reference',
            v_replacement.supplier_external_reference,
        'recipient_phone', v_replacement.recipient_phone,
        'carrier', v_replacement.carrier,
        'submission_authorized', true,
        'idempotent', false
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_prepare_reprocessing(
        uuid, uuid, uuid, text, text, uuid
    )
FROM PUBLIC, anon, authenticated, service_role;

-- Execution grant intentionally deferred until the
-- trusted administrator Edge Function is implemented.

COMMIT;
