BEGIN;

CREATE FUNCTION public.commercial_prepare_refund_execution(
    p_execution_id uuid,
    p_request_id uuid,
    p_admin_user_id uuid,
    p_environment text,
    p_amount_cents bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_request public.commercial_refund_requests%ROWTYPE;
    v_funding public.commercial_credit_fundings%ROWTYPE;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_existing public.commercial_refund_executions%ROWTYPE;
    v_account_id uuid;
    v_refunded bigint;
    v_losses bigint;
BEGIN
    IF p_execution_id IS NULL
       OR p_request_id IS NULL
       OR p_admin_user_id IS NULL
       OR p_amount_cents IS NULL
       OR p_amount_cents <= 0
       OR p_environment IS NULL
       OR p_environment NOT IN ('test', 'live')
       OR p_environment IS DISTINCT FROM
          public.commercial_funding_environment()
    THEN
        RAISE EXCEPTION 'INVALID_REFUND_AUTHORIZATION';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM auth.users
        WHERE id = p_admin_user_id
    ) THEN
        RAISE EXCEPTION 'INVALID_ADMIN_ACTOR';
    END IF;

    SELECT account_id INTO STRICT v_account_id
    FROM public.commercial_refund_requests
    WHERE id = p_request_id;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCOUNT_UNAVAILABLE';
    END IF;

    SELECT * INTO STRICT v_request
    FROM public.commercial_refund_requests
    WHERE id = p_request_id
    FOR UPDATE;

    SELECT * INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = v_request.funding_id
    FOR UPDATE;

    SELECT * INTO v_existing
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_existing.request_id IS DISTINCT FROM p_request_id
           OR v_existing.admin_user_id IS DISTINCT FROM p_admin_user_id
           OR v_existing.stripe_environment IS DISTINCT FROM p_environment
           OR v_existing.amount_cents IS DISTINCT FROM p_amount_cents
        THEN
            RAISE EXCEPTION 'REFUND_EXECUTION_CONFLICT';
        END IF;

        RETURN jsonb_build_object(
            'result', 'idempotent_replay',
            'execution_id', p_execution_id,
            'execution_status', v_existing.execution_status,
            'submission_authorized', false
        );
    END IF;

    IF v_request.status <> 'approved'
       OR v_funding.status <> 'credited'
       OR v_funding.account_id IS DISTINCT FROM v_account_id
       OR v_funding.stripe_environment IS DISTINCT FROM p_environment
       OR v_funding.stripe_payment_intent_id IS NULL
       OR v_funding.stripe_payment_intent_id NOT LIKE 'pi_%'
    THEN
        RAISE EXCEPTION 'FUNDING_NOT_REFUNDABLE';
    END IF;

    PERFORM public.commercial_assert_spending_allowed(
        v_account_id
    );

    SELECT * INTO STRICT v_wallet
    FROM public.commercial_wallets
    WHERE account_id = v_account_id
      AND wallet_type = 'business'
      AND currency = 'USD'
    FOR UPDATE;

    SELECT COALESCE(sum(amount_cents), 0)
    INTO v_refunded
    FROM public.commercial_funding_refunds
    WHERE funding_id = v_funding.id;

    SELECT COALESCE(sum(amount_cents), 0)
    INTO v_losses
    FROM public.commercial_funding_disputes
    WHERE funding_id = v_funding.id
      AND status = 'lost'
      AND reconciliation_status = 'reconciled';

    IF p_amount_cents >
        v_request.requested_cents -
        GREATEST(
            v_refunded - v_request.refunded_before_cents,
            0
        )
    THEN
        RAISE EXCEPTION 'REFUND_EXCEEDS_APPROVAL';
    END IF;

    IF p_amount_cents >
        v_funding.credit_cents - v_refunded - v_losses
    THEN
        RAISE EXCEPTION 'REFUND_EXCEEDS_FUNDING';
    END IF;

    IF v_wallet.deficit_cents > 0
       OR v_wallet.available_cents < p_amount_cents
    THEN
        RAISE EXCEPTION 'INSUFFICIENT_REFUND_CREDIT';
    END IF;

    INSERT INTO public.commercial_refund_executions (
        execution_id,
        request_id,
        account_id,
        funding_id,
        admin_user_id,
        stripe_environment,
        stripe_payment_intent_id,
        amount_cents,
        idempotency_key
    )
    VALUES (
        p_execution_id,
        p_request_id,
        v_account_id,
        v_funding.id,
        p_admin_user_id,
        p_environment,
        v_funding.stripe_payment_intent_id,
        p_amount_cents,
        'boulio-commercial-refund-' || p_execution_id::text
    );

    RETURN jsonb_build_object(
        'result', 'prepared',
        'execution_id', p_execution_id,
        'execution_status', 'prepared',
        'submission_authorized', false
    );
END;
$$;


CREATE FUNCTION public.commercial_claim_refund_submission(
    p_execution_id uuid,
    p_admin_user_id uuid,
    p_environment text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_execution public.commercial_refund_executions%ROWTYPE;
    v_request public.commercial_refund_requests%ROWTYPE;
    v_funding public.commercial_credit_fundings%ROWTYPE;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_account_id uuid;
    v_refunded bigint;
    v_losses bigint;
BEGIN
    IF p_execution_id IS NULL
       OR p_admin_user_id IS NULL
       OR p_environment IS NULL
       OR p_environment NOT IN ('test', 'live')
       OR p_environment IS DISTINCT FROM
          public.commercial_funding_environment()
    THEN
        RAISE EXCEPTION 'INVALID_REFUND_AUTHORIZATION';
    END IF;

    SELECT account_id INTO STRICT v_account_id
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCOUNT_UNAVAILABLE';
    END IF;

    SELECT * INTO STRICT v_execution
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id;

    SELECT * INTO STRICT v_request
    FROM public.commercial_refund_requests
    WHERE id = v_execution.request_id
    FOR UPDATE;

    SELECT * INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = v_execution.funding_id
    FOR UPDATE;

    SELECT * INTO STRICT v_execution
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id
    FOR UPDATE;

    IF v_execution.admin_user_id IS DISTINCT FROM p_admin_user_id
       OR v_execution.stripe_environment IS DISTINCT FROM p_environment
    THEN
        RAISE EXCEPTION 'REFUND_AUTHORIZATION_MISMATCH';
    END IF;

    IF v_execution.execution_status <> 'prepared' THEN
        RETURN jsonb_build_object(
            'result', 'submission_denied',
            'submission_authorized', false,
            'execution_status', v_execution.execution_status
        );
    END IF;

    IF v_request.status <> 'approved'
       OR v_request.account_id IS DISTINCT FROM v_account_id
       OR v_request.funding_id IS DISTINCT FROM v_funding.id
       OR v_funding.account_id IS DISTINCT FROM v_account_id
       OR v_funding.status <> 'credited'
       OR v_funding.stripe_environment IS DISTINCT FROM p_environment
       OR v_funding.stripe_payment_intent_id IS DISTINCT FROM
          v_execution.stripe_payment_intent_id
    THEN
        RAISE EXCEPTION 'FUNDING_NOT_REFUNDABLE';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.commercial_funding_disputes d
        JOIN public.commercial_credit_fundings f
          ON f.id = d.funding_id
        WHERE f.account_id = v_account_id
          AND (
              d.status = 'open'
              OR d.reconciliation_status = 'pending'
          )
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_DISPUTE_RESTRICTION';
    END IF;

    SELECT * INTO STRICT v_wallet
    FROM public.commercial_wallets
    WHERE account_id = v_account_id
      AND wallet_type = 'business'
      AND currency = 'USD'
    FOR UPDATE;

    SELECT COALESCE(sum(amount_cents), 0)
    INTO v_refunded
    FROM public.commercial_funding_refunds
    WHERE funding_id = v_funding.id;

    SELECT COALESCE(sum(amount_cents), 0)
    INTO v_losses
    FROM public.commercial_funding_disputes
    WHERE funding_id = v_funding.id
      AND status = 'lost'
      AND reconciliation_status = 'reconciled';

    IF v_execution.amount_cents >
        v_request.requested_cents -
        GREATEST(
            v_refunded - v_request.refunded_before_cents,
            0
        )
    THEN
        RAISE EXCEPTION 'REFUND_EXCEEDS_APPROVAL';
    END IF;

    IF v_execution.amount_cents >
        v_funding.credit_cents - v_refunded - v_losses
    THEN
        RAISE EXCEPTION 'REFUND_EXCEEDS_FUNDING';
    END IF;

    IF v_wallet.deficit_cents > 0
       OR v_wallet.available_cents < v_execution.amount_cents
    THEN
        RAISE EXCEPTION 'INSUFFICIENT_REFUND_CREDIT';
    END IF;

    UPDATE public.commercial_refund_executions
    SET execution_status = 'submitting',
        updated_at = now()
    WHERE execution_id = p_execution_id;

    RETURN jsonb_build_object(
        'result', 'claimed',
        'submission_authorized', true,
        'execution_id', v_execution.execution_id,
        'request_id', v_execution.request_id,
        'account_id', v_execution.account_id,
        'funding_id', v_execution.funding_id,
        'payment_intent_id',
            v_execution.stripe_payment_intent_id,
        'stripe_environment', v_execution.stripe_environment,
        'amount_cents', v_execution.amount_cents,
        'idempotency_key', v_execution.idempotency_key
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_prepare_refund_execution(
        uuid, uuid, uuid, text, bigint
    ),
    public.commercial_claim_refund_submission(
        uuid, uuid, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_prepare_refund_execution(
        uuid, uuid, uuid, text, bigint
    ),
    public.commercial_claim_refund_submission(
        uuid, uuid, text
    )
TO service_role;

COMMIT;
