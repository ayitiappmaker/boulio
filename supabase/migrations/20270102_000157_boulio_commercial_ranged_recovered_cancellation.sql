BEGIN;

CREATE FUNCTION public.commercial_record_ranged_recovered_cancellation(
    p_authorization_id uuid,
    p_external_reference uuid,
    p_environment text,
    p_supplier_transaction_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_auth public.commercial_ranged_authorizations%ROWTYPE;
BEGIN
    SELECT *
    INTO STRICT v_auth
    FROM public.commercial_ranged_authorizations
    WHERE id = p_authorization_id
    FOR UPDATE;

    IF v_auth.supplier_external_reference
            IS DISTINCT FROM p_external_reference
        OR v_auth.supplier_environment
            IS DISTINCT FROM p_environment
    THEN
        RAISE EXCEPTION 'RANGED_AUTHORIZATION_IDENTITY_MISMATCH';
    END IF;

    IF p_supplier_transaction_id IS NULL
        OR p_supplier_transaction_id !~ '^[1-9][0-9]{0,18}$'
        OR (
            v_auth.supplier_transaction_id IS NOT NULL
            AND v_auth.supplier_transaction_id
                IS DISTINCT FROM p_supplier_transaction_id
        )
    THEN
        RAISE EXCEPTION 'INVALID_RANGED_SUPPLIER_TRANSACTION';
    END IF;

    IF v_auth.status NOT IN (
        'authorizing',
        'authorization_unknown',
        'authorized',
        'cancelling',
        'cancellation_unknown',
        'cancelled'
    ) OR EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE ranged_authorization_id = v_auth.id
    ) THEN
        RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_STATE';
    END IF;

    IF v_auth.status <> 'cancelled' THEN
        UPDATE public.commercial_ranged_authorizations
        SET status = 'cancelled',
            supplier_transaction_id = p_supplier_transaction_id,
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_auth.id;
    END IF;

    RETURN jsonb_build_object(
        'authorization_id', v_auth.id,
        'status', 'cancelled'
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_record_ranged_recovered_cancellation(
        uuid, uuid, text, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_record_ranged_recovered_cancellation(
        uuid, uuid, text, text
    )
TO service_role;

COMMIT;
