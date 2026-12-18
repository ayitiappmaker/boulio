BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_create_funding(
    p_account_id uuid,
    p_request_id uuid,
    p_credit_cents bigint
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_policy public.commercial_funding_policy%ROWTYPE;
    v_existing public.commercial_credit_fundings%ROWTYPE;
    v_funding_id uuid;
BEGIN
    IF current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF p_account_id IS NULL
       OR p_request_id IS NULL
       OR p_credit_cents IS NULL THEN
        RAISE EXCEPTION 'INVALID_FUNDING_REQUEST';
    END IF;

    IF NOT public.commercial_has_access(
        p_account_id, true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_funding:' || p_account_id::text,
            0
        )
    );

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED';
    END IF;

    SELECT *
    INTO STRICT v_policy
    FROM public.commercial_funding_policy
    WHERE currency = 'USD';

    IF v_policy.fee_enabled THEN
        RAISE EXCEPTION 'FUNDING_FEES_NOT_SUPPORTED';
    END IF;

    SELECT *
    INTO v_existing
    FROM public.commercial_credit_fundings
    WHERE account_id = p_account_id
      AND request_id = p_request_id;

    IF FOUND THEN
        IF v_existing.credit_cents <> p_credit_cents
           OR v_existing.created_by <> v_user_id
           OR v_existing.stripe_environment <> 'test'
        THEN
            RAISE EXCEPTION
                'FUNDING_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_existing.id;
    END IF;

    IF p_credit_cents < v_policy.minimum_cents
       OR p_credit_cents > v_policy.maximum_cents
    THEN
        RAISE EXCEPTION 'FUNDING_AMOUNT_OUT_OF_RANGE';
    END IF;

    SELECT *
    INTO v_existing
    FROM public.commercial_credit_fundings
    WHERE account_id = p_account_id
      AND status = 'pending';

    IF FOUND THEN
        IF v_existing.created_by <> v_user_id
           OR v_existing.credit_cents <> p_credit_cents
           OR v_existing.stripe_environment <> 'test'
        THEN
            RAISE EXCEPTION 'COMMERCIAL_FUNDING_ALREADY_PENDING';
        END IF;

        RETURN v_existing.id;
    END IF;

    INSERT INTO public.commercial_credit_fundings (
        account_id,
        created_by,
        request_id,
        currency,
        credit_cents,
        fee_cents,
        total_cents,
        stripe_environment
    )
    VALUES (
        p_account_id,
        v_user_id,
        p_request_id,
        'USD',
        p_credit_cents,
        0,
        p_credit_cents,
        'test'
    )
    ON CONFLICT (account_id, request_id)
    DO NOTHING
    RETURNING id INTO v_funding_id;

    IF v_funding_id IS NOT NULL THEN
        RETURN v_funding_id;
    END IF;

    SELECT *
    INTO STRICT v_existing
    FROM public.commercial_credit_fundings
    WHERE account_id = p_account_id
      AND request_id = p_request_id;

    IF v_existing.credit_cents <> p_credit_cents
       OR v_existing.created_by <> v_user_id
       OR v_existing.stripe_environment <> 'test'
    THEN
        RAISE EXCEPTION 'FUNDING_IDEMPOTENCY_CONFLICT';
    END IF;

    RETURN v_existing.id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_create_funding(uuid, uuid, bigint)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_create_funding(uuid, uuid, bigint)
TO authenticated;

COMMIT;
