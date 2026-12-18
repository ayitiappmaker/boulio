BEGIN;

CREATE FUNCTION public.commercial_bind_funding_intent(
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
    v_funding public.commercial_credit_fundings%ROWTYPE;
BEGIN
    IF current_database() <> 'boulio_sandbox' THEN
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
       OR v_funding.stripe_environment <> 'test'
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


CREATE FUNCTION public.commercial_confirm_funding(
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
    v_funding public.commercial_credit_fundings%ROWTYPE;
    v_wallet_id uuid;
    v_ledger_id uuid;
    v_deficit bigint;
    v_settlement bigint;
BEGIN
    IF current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    SELECT *
    INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
    FOR UPDATE;

    IF p_user_id IS DISTINCT FROM v_funding.created_by
       OR p_account_id IS DISTINCT FROM v_funding.account_id
       OR p_environment IS DISTINCT FROM 'test'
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
