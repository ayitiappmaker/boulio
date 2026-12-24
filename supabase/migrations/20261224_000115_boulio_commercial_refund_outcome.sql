BEGIN;

CREATE FUNCTION public.commercial_record_refund_outcome(
    p_execution_id uuid,
    p_environment text,
    p_outcome text,
    p_stripe_refund_id text DEFAULT NULL,
    p_payment_intent_id text DEFAULT NULL,
    p_amount_cents bigint DEFAULT NULL,
    p_currency text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_execution public.commercial_refund_executions%ROWTYPE;
    v_account_id uuid;
    v_status text;
    v_refund_id uuid;
BEGIN
    IF p_execution_id IS NULL
       OR p_environment IS NULL
       OR p_environment NOT IN ('test', 'live')
       OR p_environment IS DISTINCT FROM
          public.commercial_funding_environment()
       OR p_outcome IS NULL
       OR p_outcome NOT IN (
           'succeeded', 'pending', 'failed',
           'outcome_unknown'
       )
    THEN
        RAISE EXCEPTION 'INVALID_REFUND_OUTCOME';
    END IF;

    SELECT account_id INTO STRICT v_account_id
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
    FOR UPDATE;

    SELECT * INTO STRICT v_execution
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id;

    PERFORM 1
    FROM public.commercial_credit_fundings
    WHERE id = v_execution.funding_id
    FOR UPDATE;

    SELECT * INTO STRICT v_execution
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id
    FOR UPDATE;

    IF v_execution.stripe_environment
       IS DISTINCT FROM p_environment
    THEN
        RAISE EXCEPTION 'REFUND_ENVIRONMENT_MISMATCH';
    END IF;

    IF v_execution.execution_status IN (
        'reconciled', 'failed'
    ) THEN
        RETURN jsonb_build_object(
            'result', 'already_terminal',
            'execution_id', p_execution_id,
            'execution_status',
                v_execution.execution_status,
            'stripe_refund_id',
                v_execution.stripe_refund_id
        );
    END IF;

    IF v_execution.execution_status = 'prepared' THEN
        RAISE EXCEPTION 'REFUND_SUBMISSION_NOT_CLAIMED';
    END IF;

    IF p_outcome = 'outcome_unknown' THEN
        IF v_execution.execution_status = 'submitting' THEN
            UPDATE public.commercial_refund_executions
            SET execution_status = 'outcome_unknown',
                updated_at = now()
            WHERE execution_id = p_execution_id;

            v_execution.execution_status :=
                'outcome_unknown';
        END IF;

        RETURN jsonb_build_object(
            'result', 'recovery_required',
            'execution_id', p_execution_id,
            'execution_status',
                v_execution.execution_status
        );
    END IF;

    IF p_stripe_refund_id IS NULL
       OR p_stripe_refund_id !~ '^re_[A-Za-z0-9]+$'
       OR p_payment_intent_id IS DISTINCT FROM
          v_execution.stripe_payment_intent_id
       OR p_amount_cents IS DISTINCT FROM
          v_execution.amount_cents
       OR p_currency IS DISTINCT FROM 'usd'
    THEN
        RAISE EXCEPTION 'REFUND_EVIDENCE_MISMATCH';
    END IF;

    IF v_execution.stripe_refund_id IS NOT NULL
       AND v_execution.stripe_refund_id
           IS DISTINCT FROM p_stripe_refund_id
    THEN
        RAISE EXCEPTION 'REFUND_ID_CONFLICT';
    END IF;

    IF v_execution.execution_status =
       'reconciliation_required'
       AND p_outcome <> 'succeeded'
    THEN
        RAISE EXCEPTION 'REFUND_OUTCOME_CONFLICT';
    END IF;

    IF p_outcome = 'failed'
       AND EXISTS (
           SELECT 1
           FROM public.commercial_funding_refunds
           WHERE stripe_environment = p_environment
             AND stripe_refund_id = p_stripe_refund_id
       )
    THEN
        RAISE EXCEPTION 'REFUND_OUTCOME_CONFLICT';
    END IF;

    IF p_outcome = 'succeeded' THEN
        BEGIN
            v_refund_id :=
                public.commercial_apply_funding_refund(
                    v_execution.funding_id,
                    p_stripe_refund_id,
                    'admin_refund:' || p_execution_id::text,
                    p_payment_intent_id,
                    p_amount_cents,
                    p_currency,
                    p_environment
                );

            IF v_refund_id IS NULL THEN
                RAISE EXCEPTION 'REFUND_LEDGER_MISSING';
            END IF;

            v_status := 'reconciled';

        EXCEPTION WHEN OTHERS THEN
            v_status := 'reconciliation_required';
        END;
    ELSIF p_outcome = 'pending' THEN
        v_status := 'pending';
    ELSE
        v_status := 'failed';
    END IF;

    UPDATE public.commercial_refund_executions
    SET execution_status = v_status,
        stripe_refund_id = p_stripe_refund_id,
        updated_at = now()
    WHERE execution_id = p_execution_id;

    RETURN jsonb_build_object(
        'result', v_status,
        'execution_id', p_execution_id,
        'execution_status', v_status,
        'stripe_refund_id', p_stripe_refund_id,
        'refund_ledger_record_id', v_refund_id
    );
END;
$$;


CREATE FUNCTION public.commercial_cancel_prepared_refund(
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
    v_account_id uuid;
BEGIN
    IF p_execution_id IS NULL
       OR p_admin_user_id IS NULL
       OR p_environment IS NULL
       OR p_environment NOT IN ('test', 'live')
    THEN
        RAISE EXCEPTION 'INVALID_REFUND_CANCELLATION';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM auth.users
        WHERE id = p_admin_user_id
    ) THEN
        RAISE EXCEPTION 'INVALID_ADMIN_ACTOR';
    END IF;

    SELECT account_id INTO STRICT v_account_id
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
    FOR UPDATE;

    SELECT * INTO STRICT v_execution
    FROM public.commercial_refund_executions
    WHERE execution_id = p_execution_id
    FOR UPDATE;

    IF v_execution.stripe_environment
       IS DISTINCT FROM p_environment
    THEN
        RAISE EXCEPTION 'REFUND_ENVIRONMENT_MISMATCH';
    END IF;

    IF v_execution.execution_status <> 'prepared'
       OR v_execution.stripe_refund_id IS NOT NULL
    THEN
        RAISE EXCEPTION 'REFUND_CANCELLATION_DENIED';
    END IF;

    UPDATE public.commercial_refund_executions
    SET execution_status = 'failed',
        updated_at = now()
    WHERE execution_id = p_execution_id;

    RETURN jsonb_build_object(
        'result', 'canceled_before_submission',
        'execution_id', p_execution_id,
        'execution_status', 'failed',
        'canceled_by', p_admin_user_id
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_record_refund_outcome(
        uuid, text, text, text, text, bigint, text
    ),
    public.commercial_cancel_prepared_refund(
        uuid, uuid, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_record_refund_outcome(
        uuid, text, text, text, text, bigint, text
    ),
    public.commercial_cancel_prepared_refund(
        uuid, uuid, text
    )
TO service_role;

COMMIT;
