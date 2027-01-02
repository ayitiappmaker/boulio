BEGIN;

CREATE FUNCTION public.commercial_get_ranged_recovery_context(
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
    v_transaction public.commercial_transactions%ROWTYPE;
    v_product_id text;
BEGIN
    -- Validate the original seller and current membership.
    PERFORM public.commercial_get_ranged_quote(
        p_user_id, p_authorization_id
    );

    SELECT *
    INTO STRICT v_auth
    FROM public.commercial_ranged_authorizations
    WHERE id = p_authorization_id;

    IF (
        pg_catalog.current_database() = 'boulio_sandbox'
        AND v_auth.supplier_environment <> 'preproduction'
    ) OR (
        pg_catalog.current_database() <> 'boulio_sandbox'
        AND v_auth.supplier_environment <> 'production'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED';
    END IF;

    SELECT supplier_product_id
    INTO STRICT v_product_id
    FROM public.commercial_supplier_ranged_products
    WHERE id = v_auth.ranged_product_id
        AND supplier_environment = v_auth.supplier_environment;

    SELECT *
    INTO v_transaction
    FROM public.commercial_transactions
    WHERE ranged_authorization_id = v_auth.id;

    IF v_auth.status = 'confirmation_claimed'
        AND v_transaction.id IS NULL
    THEN
        RAISE EXCEPTION 'RANGED_TRANSACTION_LINK_MISSING';
    END IF;

    RETURN jsonb_build_object(
        'authorization_id', v_auth.id,
        'status', v_auth.status,
        'supplier_environment', v_auth.supplier_environment,
        'supplier_external_reference',
            v_auth.supplier_external_reference,
        'supplier_transaction_id',
            v_auth.supplier_transaction_id,
        'supplier_product_id', v_product_id,
        'recipient_phone', v_auth.recipient_phone,
        'source_amount_cents', v_auth.source_amount_cents,
        'expires_at', v_auth.expires_at,
        'transaction_id', v_transaction.id,
        'transaction_status', v_transaction.status
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_ranged_recovery_context(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_ranged_recovery_context(uuid, uuid)
TO service_role;

COMMIT;
