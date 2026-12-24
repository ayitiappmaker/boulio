BEGIN;

CREATE FUNCTION public.claim_topup_refund_submission(
    p_request_id uuid,
    p_admin_user_id uuid,
    p_environment text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_request public.topup_refund_executions%ROWTYPE;
    v_order public.topup_orders%ROWTYPE;
    v_order_id uuid;
    v_remaining_cents bigint;
BEGIN
    IF p_request_id IS NULL
        OR p_admin_user_id IS NULL
        OR p_environment IS NULL
        OR p_environment NOT IN ('test', 'live')
    THEN
        RETURN jsonb_build_object(
            'result', 'invalid_request',
            'submission_authorized', false
        );
    END IF;

    SELECT order_id
    INTO v_order_id
    FROM public.topup_refund_executions
    WHERE request_id = p_request_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'result', 'request_not_found',
            'submission_authorized', false
        );
    END IF;

    SELECT *
    INTO v_order
    FROM public.topup_orders
    WHERE id = v_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'result', 'order_not_found',
            'submission_authorized', false
        );
    END IF;

    SELECT *
    INTO v_request
    FROM public.topup_refund_executions
    WHERE request_id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'result', 'request_not_found',
            'submission_authorized', false
        );
    END IF;

    IF v_request.admin_user_id IS DISTINCT FROM p_admin_user_id
        OR v_request.stripe_environment IS DISTINCT FROM p_environment
    THEN
        RETURN jsonb_build_object(
            'result', 'authorization_mismatch',
            'submission_authorized', false
        );
    END IF;

    IF v_request.execution_status <> 'prepared' THEN
        RETURN jsonb_build_object(
            'result', 'already_claimed',
            'execution_status', v_request.execution_status,
            'stripe_refund_id', v_request.stripe_refund_id,
            'submission_authorized', false
        );
    END IF;

    IF v_order.stripe_payment_intent_id
        IS DISTINCT FROM v_request.stripe_payment_intent_id
        OR v_order.payment_status IS NULL
        OR v_order.payment_status NOT IN ('paid', 'partially_refunded')
        OR v_order.supplier_status IS NULL
        OR v_order.supplier_status IN ('processing', 'pending')
    THEN
        RETURN jsonb_build_object(
            'result', 'order_no_longer_eligible',
            'submission_authorized', false
        );
    END IF;

    v_remaining_cents := round(
        (
            v_order.total_usd
            - coalesce(v_order.refunded_amount_usd, 0)
        ) * 100
    )::bigint;

    IF v_remaining_cents IS NULL
        OR v_request.amount_cents > v_remaining_cents
    THEN
        RETURN jsonb_build_object(
            'result', 'refund_exceeds_balance',
            'submission_authorized', false
        );
    END IF;

    UPDATE public.topup_refund_executions
    SET execution_status = 'submitting',
        updated_at = now()
    WHERE request_id = p_request_id;

    RETURN jsonb_build_object(
        'result', 'claimed',
        'submission_authorized', true,
        'request_id', v_request.request_id,
        'order_id', v_request.order_id,
        'payment_intent_id', v_request.stripe_payment_intent_id,
        'amount_cents', v_request.amount_cents,
        'stripe_environment', v_request.stripe_environment,
        'idempotency_key', v_request.idempotency_key
    );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_topup_refund_submission(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_topup_refund_submission(
    uuid, uuid, text
) TO service_role;

COMMIT;
