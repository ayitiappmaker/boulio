BEGIN;

CREATE FUNCTION public.commercial_transition_ranged_authorization(
    p_authorization_id uuid,
    p_external_reference uuid,
    p_environment text,
    p_action text,
    p_supplier_transaction_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_auth public.commercial_ranged_authorizations%ROWTYPE;
    v_claimed boolean := false;
    v_next_status text;
BEGIN
    SELECT *
    INTO v_auth
    FROM public.commercial_ranged_authorizations
    WHERE id = p_authorization_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RANGED_AUTHORIZATION_NOT_FOUND';
    END IF;

    IF v_auth.supplier_external_reference
            IS DISTINCT FROM p_external_reference
        OR v_auth.supplier_environment
            IS DISTINCT FROM p_environment
    THEN
        RAISE EXCEPTION 'RANGED_AUTHORIZATION_IDENTITY_MISMATCH';
    END IF;

    IF p_supplier_transaction_id IS NOT NULL
        AND (
            p_supplier_transaction_id !~ '^[1-9][0-9]{0,18}$'
            OR (
                v_auth.supplier_transaction_id IS NOT NULL
                AND v_auth.supplier_transaction_id
                    IS DISTINCT FROM p_supplier_transaction_id
            )
        )
    THEN
        RAISE EXCEPTION 'INVALID_RANGED_SUPPLIER_TRANSACTION';
    END IF;

    CASE p_action

        WHEN 'authorization_unknown' THEN
            IF v_auth.status NOT IN (
                'authorizing', 'authorization_unknown'
            ) THEN
                RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_STATE';
            END IF;

            v_next_status := 'authorization_unknown';

        WHEN 'begin_cancellation' THEN

            IF v_auth.supplier_transaction_id IS NULL
                OR v_auth.supplier_transaction_id
                    IS DISTINCT FROM p_supplier_transaction_id
            THEN
                RAISE EXCEPTION 'INVALID_RANGED_SUPPLIER_TRANSACTION';
            END IF;

            IF v_auth.status IN (
                'authorized', 'authorization_unknown'
            ) THEN
                v_next_status := 'cancelling';
                v_claimed := true;

            ELSIF v_auth.status IN (
                'cancelling', 'cancellation_unknown', 'cancelled'
            ) THEN
                v_next_status := v_auth.status;

            ELSE
                RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_STATE';
            END IF;

        WHEN 'cancellation_unknown' THEN

            IF v_auth.status NOT IN (
                'cancelling', 'cancellation_unknown'
            ) THEN
                RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_STATE';
            END IF;

            IF v_auth.supplier_transaction_id IS NULL
                OR v_auth.supplier_transaction_id
                    IS DISTINCT FROM p_supplier_transaction_id
            THEN
                RAISE EXCEPTION 'INVALID_RANGED_SUPPLIER_TRANSACTION';
            END IF;

            v_next_status := 'cancellation_unknown';

        WHEN 'record_cancelled' THEN

            IF v_auth.status NOT IN (
                'cancelling', 'cancellation_unknown', 'cancelled'
            ) THEN
                RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_STATE';
            END IF;

            IF v_auth.supplier_transaction_id IS NULL
                OR v_auth.supplier_transaction_id
                    IS DISTINCT FROM p_supplier_transaction_id
            THEN
                RAISE EXCEPTION 'INVALID_RANGED_SUPPLIER_TRANSACTION';
            END IF;

            v_next_status := 'cancelled';

        ELSE
            RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_ACTION';

    END CASE;

    IF v_auth.status IS DISTINCT FROM v_next_status
        OR (
            v_auth.supplier_transaction_id IS NULL
            AND p_supplier_transaction_id IS NOT NULL
        )
    THEN
        UPDATE public.commercial_ranged_authorizations
        SET status = v_next_status,
            supplier_transaction_id = COALESCE(
                supplier_transaction_id,
                p_supplier_transaction_id
            ),
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_auth.id
        RETURNING * INTO v_auth;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'authorization_id', v_auth.id,
        'status', v_auth.status,
        'cancellation_claimed', v_claimed,
        'supplier_transaction_id',
            v_auth.supplier_transaction_id,
        'supplier_external_reference',
            v_auth.supplier_external_reference,
        'supplier_environment',
            v_auth.supplier_environment
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_transition_ranged_authorization(
        uuid, uuid, text, text, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_transition_ranged_authorization(
        uuid, uuid, text, text, text
    )
TO service_role;

COMMIT;
