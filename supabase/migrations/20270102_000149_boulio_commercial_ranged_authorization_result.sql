BEGIN;

CREATE FUNCTION public.commercial_record_ranged_authorization(
    p_authorization_id uuid,
    p_external_reference uuid,
    p_environment text,
    p_supplier_transaction_id text,
    p_adjusted_source_usd numeric,
    p_recipient_htg numeric,
    p_supplier_cost_cents bigint,
    p_supplier_fee_cents bigint,
    p_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_auth public.commercial_ranged_authorizations%ROWTYPE;
    v_product public.commercial_supplier_ranged_products%ROWTYPE;
    v_prices jsonb;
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

    -- An existing quote must never be repriced or overwritten.
    IF v_auth.status = 'authorized' THEN
        IF v_auth.supplier_transaction_id
                IS DISTINCT FROM p_supplier_transaction_id
            OR v_auth.adjusted_source_usd
                IS DISTINCT FROM p_adjusted_source_usd
            OR v_auth.recipient_htg
                IS DISTINCT FROM p_recipient_htg
            OR v_auth.supplier_cost_cents
                IS DISTINCT FROM p_supplier_cost_cents
            OR v_auth.supplier_fee_cents
                IS DISTINCT FROM p_supplier_fee_cents
            OR v_auth.expires_at
                IS DISTINCT FROM p_expires_at
        THEN
            RAISE EXCEPTION 'RANGED_AUTHORIZATION_RESULT_CONFLICT';
        END IF;

        RETURN pg_catalog.to_jsonb(v_auth);
    END IF;

    IF v_auth.status NOT IN (
        'authorizing',
        'authorization_unknown'
    ) THEN
        RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_STATE';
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

    IF p_expires_at IS NULL
        OR NOT pg_catalog.isfinite(p_expires_at)
        OR p_expires_at <= pg_catalog.clock_timestamp()
    THEN
        RAISE EXCEPTION 'RANGED_QUOTE_EXPIRED';
    END IF;

    SELECT *
    INTO STRICT v_product
    FROM public.commercial_supplier_ranged_products
    WHERE id = v_auth.ranged_product_id
        AND supplier_environment = p_environment;

    IF (
        p_adjusted_source_usd BETWEEN
            v_product.source_min_usd
            AND v_product.source_max_usd
    ) IS NOT TRUE
    THEN
        RAISE EXCEPTION 'RANGED_SOURCE_AMOUNT_OUT_OF_RANGE';
    END IF;

    IF (
        p_recipient_htg BETWEEN
            (
                v_product.recipient_benefits
                #>> '{0,amount,total_including_tax,min}'
            )::numeric
            AND
            (
                v_product.recipient_benefits
                #>> '{0,amount,total_including_tax,max}'
            )::numeric
    ) IS NOT TRUE
    THEN
        RAISE EXCEPTION 'RANGED_RECIPIENT_AMOUNT_OUT_OF_RANGE';
    END IF;

    -- Reuse the existing RA03 pricing structure.
    v_prices :=
        public.commercial_calculate_ranged_quote_prices(
            v_auth.account_id,
            v_auth.agent_id,
            v_auth.ranged_product_id,
            v_auth.supplier_environment,
            p_supplier_cost_cents,
            p_supplier_fee_cents
        );

    UPDATE public.commercial_ranged_authorizations
    SET supplier_transaction_id = p_supplier_transaction_id,
        adjusted_source_usd = p_adjusted_source_usd,
        recipient_htg = p_recipient_htg,
        supplier_cost_cents = p_supplier_cost_cents,
        supplier_fee_cents = p_supplier_fee_cents,
        boulio_wholesale_cents =
            (v_prices->>'boulio_wholesale_cents')::bigint,
        purchase_cents =
            (v_prices->>'purchase_cents')::bigint,
        selling_cents =
            (v_prices->>'selling_cents')::bigint,
        expires_at = p_expires_at,
        status = 'authorized',
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = v_auth.id
    RETURNING * INTO v_auth;

    RETURN pg_catalog.to_jsonb(v_auth);
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_record_ranged_authorization(
        uuid, uuid, text, text, numeric,
        numeric, bigint, bigint, timestamptz
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_record_ranged_authorization(
        uuid, uuid, text, text, numeric,
        numeric, bigint, bigint, timestamptz
    )
TO service_role;

COMMIT;
