BEGIN;

CREATE FUNCTION public.commercial_prepare_ranged_cancellation(
    p_user_id uuid,
    p_authorization_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_auth public.commercial_ranged_authorizations%ROWTYPE;
BEGIN
    -- Reuse the restricted seller-access validation.
    PERFORM public.commercial_get_ranged_quote(
        p_user_id, p_authorization_id
    );

    SELECT *
    INTO STRICT v_auth
    FROM public.commercial_ranged_authorizations
    WHERE id = p_authorization_id
    FOR UPDATE;

    IF (
        pg_catalog.current_database() = 'boulio_sandbox'
        AND v_auth.supplier_environment <> 'preproduction'
    ) OR (
        pg_catalog.current_database() <> 'boulio_sandbox'
        AND v_auth.supplier_environment <> 'production'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED';
    END IF;

    IF v_auth.supplier_transaction_id IS NULL THEN
        RAISE EXCEPTION 'RANGED_SUPPLIER_ID_UNAVAILABLE';
    END IF;

    RETURN public.commercial_transition_ranged_authorization(
        v_auth.id,
        v_auth.supplier_external_reference,
        v_auth.supplier_environment,
        'begin_cancellation',
        v_auth.supplier_transaction_id
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_prepare_ranged_cancellation(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_prepare_ranged_cancellation(uuid, uuid)
TO service_role;

COMMIT;
