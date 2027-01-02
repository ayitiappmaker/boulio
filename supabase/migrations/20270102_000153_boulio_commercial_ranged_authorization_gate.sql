BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_begin_ranged_authorization(
    p_user_id uuid,
    p_account_id uuid,
    p_request_id uuid,
    p_ranged_product_id uuid,
    p_recipient_phone text,
    p_source_amount_cents bigint,
    p_expected_environment text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_product public.commercial_supplier_ranged_products%ROWTYPE;
    v_authorization public.commercial_ranged_authorizations%ROWTYPE;
    v_role text;
    v_account_type text;
    v_membership_id uuid;
    v_agent_id uuid;
    v_previous_sub text;
    v_previous_claims text;
    v_claimed boolean := false;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_activation_controls
        WHERE singleton = true
            AND ranged_sales_enabled = true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_RANGED_SALES_DISABLED';
    END IF;

    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF p_expected_environment IS NULL
        OR p_expected_environment NOT IN (
            'production', 'preproduction'
        )
        OR p_expected_environment IS DISTINCT FROM
            public.commercial_sale_environment()
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_MISMATCH';
    END IF;

    IF p_account_id IS NULL
        OR p_request_id IS NULL
        OR p_ranged_product_id IS NULL
        OR p_recipient_phone IS NULL
        OR p_recipient_phone !~ '^\+509[0-9]{8}$'
        OR p_source_amount_cents IS NULL
        OR p_source_amount_cents <= 0
        OR p_source_amount_cents > 9007199254740991
    THEN
        RAISE EXCEPTION 'INVALID_RANGED_AUTHORIZATION_REQUEST';
    END IF;

    v_previous_sub := current_setting(
        'request.jwt.claim.sub', true
    );

    v_previous_claims := current_setting(
        'request.jwt.claims', true
    );

    PERFORM set_config(
        'request.jwt.claim.sub',
        p_user_id::text,
        true
    );

    PERFORM set_config(
        'request.jwt.claims',
        jsonb_build_object(
            'sub', p_user_id::text,
            'role', 'authenticated'
        )::text,
        true
    );

    IF auth.uid() IS DISTINCT FROM p_user_id
        OR public.commercial_has_access(
            p_account_id, false
        ) IS NOT TRUE
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    SELECT m.id, m.role, a.account_type
    INTO v_membership_id, v_role, v_account_type
    FROM public.commercial_memberships m
    JOIN public.commercial_accounts a
        ON a.id = m.account_id
    WHERE m.account_id = p_account_id
        AND m.user_id = p_user_id
        AND m.status = 'active'
        AND a.status = 'active';

    IF NOT FOUND
        OR v_role NOT IN ('owner', 'agent')
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    IF v_role = 'agent' THEN
        IF v_account_type <> 'operator' THEN
            RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
        END IF;

        SELECT id
        INTO v_agent_id
        FROM public.commercial_agents
        WHERE operator_account_id = p_account_id
            AND membership_id = v_membership_id
            AND status = 'active';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE';
        END IF;
    END IF;

    SELECT *
    INTO v_product
    FROM public.commercial_supplier_ranged_products
    WHERE id = p_ranged_product_id
        AND supplier_environment = p_expected_environment
        AND verified_at IS NOT NULL;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RANGED_PRODUCT_UNAVAILABLE';
    END IF;

    IF p_source_amount_cents::numeric / 100
        NOT BETWEEN v_product.source_min_usd
            AND v_product.source_max_usd
    THEN
        RAISE EXCEPTION 'RANGED_SOURCE_AMOUNT_OUT_OF_RANGE';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.commercial_transactions
        WHERE account_id = p_account_id
            AND request_id = p_request_id
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_REQUEST_ID_CONFLICT';
    END IF;

    INSERT INTO public.commercial_ranged_authorizations (
        account_id,
        created_by,
        agent_id,
        request_id,
        ranged_product_id,
        supplier_environment,
        recipient_phone,
        source_amount_cents
    ) VALUES (
        p_account_id,
        p_user_id,
        v_agent_id,
        p_request_id,
        p_ranged_product_id,
        p_expected_environment,
        p_recipient_phone,
        p_source_amount_cents
    )
    ON CONFLICT (account_id, request_id)
    DO NOTHING;

    SELECT *
    INTO STRICT v_authorization
    FROM public.commercial_ranged_authorizations
    WHERE account_id = p_account_id
        AND request_id = p_request_id
    FOR UPDATE;

    IF v_authorization.created_by IS DISTINCT FROM p_user_id
        OR v_authorization.agent_id IS DISTINCT FROM v_agent_id
        OR v_authorization.ranged_product_id
            IS DISTINCT FROM p_ranged_product_id
        OR v_authorization.supplier_environment
            IS DISTINCT FROM p_expected_environment
        OR v_authorization.recipient_phone
            IS DISTINCT FROM p_recipient_phone
        OR v_authorization.source_amount_cents
            IS DISTINCT FROM p_source_amount_cents
    THEN
        RAISE EXCEPTION 'RANGED_REQUEST_ID_CONFLICT';
    END IF;

    IF v_authorization.status = 'pending' THEN
        UPDATE public.commercial_ranged_authorizations
        SET status = 'authorizing',
            updated_at = now()
        WHERE id = v_authorization.id
            AND status = 'pending'
        RETURNING * INTO v_authorization;

        v_claimed := FOUND;
    END IF;

    PERFORM set_config(
        'request.jwt.claim.sub',
        COALESCE(v_previous_sub, ''),
        true
    );

    PERFORM set_config(
        'request.jwt.claims',
        COALESCE(v_previous_claims, ''),
        true
    );

    RETURN jsonb_build_object(
        'authorization_id', v_authorization.id,
        'status', v_authorization.status,
        'authorization_claimed', v_claimed,
        'supplier_environment',
            v_authorization.supplier_environment,
        'supplier_external_reference',
            v_authorization.supplier_external_reference,
        'supplier_product_id', v_product.supplier_product_id,
        'recipient_phone', v_authorization.recipient_phone,
        'source_amount_cents', v_authorization.source_amount_cents,
        'source_min_usd', v_product.source_min_usd,
        'source_max_usd', v_product.source_max_usd
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_begin_ranged_authorization(
        uuid, uuid, uuid, uuid, text, bigint, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_begin_ranged_authorization(
        uuid, uuid, uuid, uuid, text, bigint, text
    )
TO service_role;

COMMIT;
