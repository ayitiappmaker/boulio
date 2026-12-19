BEGIN;

ALTER TABLE public.commercial_activation_controls
ADD COLUMN live_funding_environment_configured
    boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.commercial_funding_environment()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT CASE
        WHEN pg_catalog.current_database() = 'boulio_sandbox'
            THEN 'test'
        WHEN EXISTS (
            SELECT 1
            FROM public.commercial_activation_controls
            WHERE singleton = true
              AND live_funding_environment_configured = true
        )
            THEN 'live'
        ELSE NULL
    END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_funding_environment()
FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.commercial_funding_payment_authorized(
    p_environment text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT COALESCE(
        p_environment = public.commercial_funding_environment()
        AND (
            p_environment = 'test'
            OR (
                p_environment = 'live'
                AND public.commercial_production_capability_enabled(
                    'funding'
                )
            )
        ),
        false
    );
$$;

REVOKE ALL ON FUNCTION
    public.commercial_funding_payment_authorized(text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_funding_payment_authorized(text)
TO service_role;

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
    v_environment text;
    v_user_id uuid;
    v_policy public.commercial_funding_policy%ROWTYPE;
    v_existing public.commercial_credit_fundings%ROWTYPE;
    v_funding_id uuid;
BEGIN
    v_environment :=
        public.commercial_funding_environment();

    IF public.commercial_funding_payment_authorized(
        v_environment
    ) IS NOT TRUE THEN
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
           OR v_existing.stripe_environment <> v_environment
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
           OR v_existing.stripe_environment <> v_environment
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
        v_environment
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
       OR v_existing.stripe_environment <> v_environment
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

CREATE OR REPLACE FUNCTION public.commercial_bind_funding_intent(
    p_funding_id uuid,
    p_user_id uuid,
    p_payment_intent_id text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_funding public.commercial_credit_fundings%ROWTYPE;
BEGIN
    v_environment :=
        public.commercial_funding_environment();

    IF v_environment IS NULL THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    IF p_payment_intent_id IS NULL
       OR p_payment_intent_id !~ '^pi_[A-Za-z0-9]+$'
    THEN
        RAISE EXCEPTION 'INVALID_PAYMENT_INTENT';
    END IF;

    SELECT *
    INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
    FOR UPDATE;

    IF p_user_id IS NULL
       OR v_funding.created_by <> p_user_id
       OR v_funding.stripe_environment <> v_environment
    THEN
        RAISE EXCEPTION 'FUNDING_ACCESS_DENIED';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_memberships m
        JOIN public.commercial_accounts a
          ON a.id = m.account_id
        WHERE m.account_id = v_funding.account_id
          AND m.user_id = p_user_id
          AND m.role = 'owner'
          AND m.status = 'active'
          AND a.status = 'active'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED';
    END IF;

    IF v_funding.stripe_payment_intent_id IS NOT NULL THEN
        IF v_funding.stripe_payment_intent_id
           <> p_payment_intent_id
        THEN
            RAISE EXCEPTION 'FUNDING_INTENT_CONFLICT';
        END IF;

        RETURN v_funding.id;
    END IF;

    IF v_funding.status <> 'pending' THEN
        RAISE EXCEPTION 'FUNDING_NOT_PENDING';
    END IF;

    UPDATE public.commercial_credit_fundings
    SET stripe_payment_intent_id = p_payment_intent_id,
        updated_at = now()
    WHERE id = p_funding_id;

    RETURN p_funding_id;
END;
$$;


CREATE OR REPLACE FUNCTION public.commercial_confirm_funding(
    p_funding_id uuid,
    p_user_id uuid,
    p_account_id uuid,
    p_payment_intent_id text,
    p_amount_cents bigint,
    p_currency text,
    p_environment text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_funding public.commercial_credit_fundings%ROWTYPE;
    v_wallet_id uuid;
    v_ledger_id uuid;
    v_deficit bigint;
    v_settlement bigint;
BEGIN
    v_environment :=
        public.commercial_funding_environment();

    IF v_environment IS NULL THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    SELECT *
    INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
    FOR UPDATE;

    IF p_user_id IS DISTINCT FROM v_funding.created_by
       OR p_account_id IS DISTINCT FROM v_funding.account_id
       OR p_environment IS DISTINCT FROM v_environment
       OR p_environment IS DISTINCT FROM
          v_funding.stripe_environment
       OR p_currency IS DISTINCT FROM 'usd'
       OR p_amount_cents IS DISTINCT FROM
          v_funding.total_cents
       OR p_payment_intent_id IS NULL
       OR p_payment_intent_id IS DISTINCT FROM
          v_funding.stripe_payment_intent_id
    THEN
        RAISE EXCEPTION 'FUNDING_PAYMENT_MISMATCH';
    END IF;

    IF v_funding.status = 'credited' THEN
        RETURN v_funding.credited_ledger_id;
    END IF;

    IF v_funding.status <> 'pending' THEN
        RAISE EXCEPTION 'FUNDING_NOT_PENDING';
    END IF;

    v_wallet_id := public.commercial_ensure_wallet(
        v_funding.account_id
    );

    SELECT deficit_cents
    INTO STRICT v_deficit
    FROM public.commercial_wallets
    WHERE id = v_wallet_id
    FOR UPDATE;

    v_settlement := LEAST(
        v_funding.credit_cents,
        v_deficit
    );

    v_ledger_id :=
        public.commercial_apply_wallet_movement(
            v_wallet_id,
            v_funding.id,
            'funding',
            v_funding.credit_cents - v_settlement,
            0,
            -v_settlement,
            'commercial_funding',
            v_funding.id::text,
            v_funding.created_by
        );

    UPDATE public.commercial_credit_fundings
    SET status = 'credited',
        credited_ledger_id = v_ledger_id,
        credited_at = now(),
        updated_at = now()
    WHERE id = p_funding_id;

    RETURN v_ledger_id;
END;
$$;


REVOKE ALL ON FUNCTION
    public.commercial_bind_funding_intent(uuid, uuid, text),
    public.commercial_confirm_funding(
        uuid, uuid, uuid, text, bigint, text, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_bind_funding_intent(uuid, uuid, text),
    public.commercial_confirm_funding(
        uuid, uuid, uuid, text, bigint, text, text
    )
TO service_role;

COMMIT;
