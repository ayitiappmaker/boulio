BEGIN;

CREATE FUNCTION public.record_topup_refund_execution_outcome(
    p_request_id uuid,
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
SET search_path = public
AS $$
DECLARE
    v_request public.topup_refund_executions%ROWTYPE;
    v_order_id uuid;
    v_result jsonb;
    v_status text;
BEGIN
    IF p_request_id IS NULL
        OR p_environment IS NULL
        OR p_environment NOT IN ('test', 'live')
        OR p_outcome IS NULL
        OR p_outcome NOT IN (
            'succeeded',
            'pending',
            'outcome_unknown',
            'failed'
        )
    THEN
        RETURN jsonb_build_object('result', 'invalid_request');
    END IF;

    SELECT order_id
    INTO v_order_id
    FROM public.topup_refund_executions
    WHERE request_id = p_request_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'request_not_found');
    END IF;

    PERFORM 1
    FROM public.topup_orders
    WHERE id = v_order_id
    FOR UPDATE;

    SELECT *
    INTO v_request
    FROM public.topup_refund_executions
    WHERE request_id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'request_not_found');
    END IF;

    IF v_request.stripe_environment IS DISTINCT FROM p_environment THEN
        RETURN jsonb_build_object('result', 'environment_mismatch');
    END IF;

    IF v_request.execution_status IN ('reconciled', 'failed') THEN
        RETURN jsonb_build_object(
            'result', 'already_terminal',
            'execution_status', v_request.execution_status,
            'stripe_refund_id', v_request.stripe_refund_id
        );
    END IF;

    IF v_request.execution_status = 'prepared' THEN
        RETURN jsonb_build_object('result', 'submission_not_claimed');
    END IF;

    IF p_outcome = 'outcome_unknown' THEN
        IF v_request.execution_status = 'submitting' THEN
            UPDATE public.topup_refund_executions
            SET execution_status = 'outcome_unknown',
                updated_at = now()
            WHERE request_id = p_request_id;
        END IF;

        RETURN jsonb_build_object(
            'result', 'recovery_required'
        );
    END IF;

    IF p_stripe_refund_id IS NULL
        OR btrim(p_stripe_refund_id) = ''
        OR p_payment_intent_id IS DISTINCT FROM v_request.stripe_payment_intent_id
        OR p_amount_cents IS DISTINCT FROM v_request.amount_cents
        OR p_currency IS DISTINCT FROM 'usd'
    THEN
        RETURN jsonb_build_object('result', 'refund_evidence_mismatch');
    END IF;

    IF v_request.stripe_refund_id IS NOT NULL
        AND v_request.stripe_refund_id IS DISTINCT FROM p_stripe_refund_id
    THEN
        RETURN jsonb_build_object('result', 'refund_id_conflict');
    END IF;

    IF v_request.execution_status = 'reconciliation_required'
        AND p_outcome <> 'succeeded'
    THEN
        RETURN jsonb_build_object('result', 'outcome_conflict');
    END IF;

    IF p_outcome = 'succeeded' THEN

        v_result := public.reconcile_existing_topup_refund(
            v_request.order_id,
            v_request.stripe_payment_intent_id,
            p_stripe_refund_id,
            v_request.amount_cents::numeric / 100,
            'usd',
            v_request.admin_user_id::text
        );

        IF v_result->>'result' IN (
            'applied',
            'idempotent_replay'
        ) THEN
            v_status := 'reconciled';
        ELSE
            v_status := 'reconciliation_required';
        END IF;

    ELSIF p_outcome = 'pending' THEN
        v_status := 'pending';

    ELSE
        v_status := 'failed';
    END IF;

    UPDATE public.topup_refund_executions
    SET execution_status = v_status,
        stripe_refund_id = p_stripe_refund_id,
        updated_at = now()
    WHERE request_id = p_request_id;

    RETURN jsonb_build_object(
        'result', v_status,
        'request_id', p_request_id,
        'stripe_refund_id', p_stripe_refund_id,
        'reconciliation', v_result
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_topup_refund_execution_outcome(
    uuid, text, text, text, text, bigint, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.record_topup_refund_execution_outcome(
    uuid, text, text, text, text, bigint, text
) TO service_role;

COMMIT;
