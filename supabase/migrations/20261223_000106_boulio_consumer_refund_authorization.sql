BEGIN;

CREATE FUNCTION public.prepare_topup_refund_execution(
    p_request_id uuid,
    p_order_id uuid,
    p_admin_user_id uuid,
    p_payment_intent_id text,
    p_environment text,
    p_amount_cents bigint,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_order public.topup_orders%ROWTYPE;
    v_existing public.topup_refund_executions%ROWTYPE;
    v_remaining_cents bigint;
    v_key text;
BEGIN
    IF p_request_id IS NULL
        OR p_order_id IS NULL
        OR p_admin_user_id IS NULL
        OR p_payment_intent_id IS NULL
        OR btrim(p_payment_intent_id) = ''
        OR p_environment IS NULL
        OR p_environment NOT IN ('test', 'live')
        OR p_amount_cents IS NULL
        OR p_amount_cents <= 0
        OR p_reason IS NULL
        OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 500
    THEN
        RETURN jsonb_build_object('result', 'invalid_request');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM auth.users
        WHERE id = p_admin_user_id
    ) THEN
        RETURN jsonb_build_object('result', 'invalid_actor');
    END IF;

    SELECT *
    INTO v_order
    FROM public.topup_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'order_not_found');
    END IF;

    SELECT *
    INTO v_existing
    FROM public.topup_refund_executions
    WHERE request_id = p_request_id;

    IF FOUND THEN
        IF v_existing.order_id IS DISTINCT FROM p_order_id
            OR v_existing.admin_user_id IS DISTINCT FROM p_admin_user_id
            OR v_existing.stripe_payment_intent_id IS DISTINCT FROM p_payment_intent_id
            OR v_existing.stripe_environment IS DISTINCT FROM p_environment
            OR v_existing.amount_cents IS DISTINCT FROM p_amount_cents
            OR v_existing.reason IS DISTINCT FROM btrim(p_reason)
        THEN
            RETURN jsonb_build_object('result', 'request_conflict');
        END IF;

        RETURN jsonb_build_object(
            'result', 'idempotent_replay',
            'request_id', v_existing.request_id,
            'execution_status', v_existing.execution_status,
            'stripe_refund_id', v_existing.stripe_refund_id,
            'idempotency_key', v_existing.idempotency_key,
            'submission_authorized', false
        );
    END IF;

    IF v_order.stripe_payment_intent_id
        IS DISTINCT FROM p_payment_intent_id
    THEN
        RETURN jsonb_build_object('result', 'payment_mismatch');
    END IF;

    IF v_order.payment_status IS NULL
        OR v_order.payment_status NOT IN ('paid', 'partially_refunded')
    THEN
        RETURN jsonb_build_object('result', 'payment_not_refundable');
    END IF;

    IF v_order.supplier_status IS NULL
        OR v_order.supplier_status IN ('processing', 'pending')
    THEN
        RETURN jsonb_build_object('result', 'supplier_outcome_unresolved');
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.topup_refund_executions
        WHERE order_id = p_order_id
          AND execution_status NOT IN ('reconciled', 'failed')
    ) THEN
        RETURN jsonb_build_object('result', 'refund_execution_unresolved');
    END IF;

    v_remaining_cents := round(
        (
            v_order.total_usd
            - coalesce(v_order.refunded_amount_usd, 0)
        ) * 100
    )::bigint;

    IF v_remaining_cents IS NULL
        OR p_amount_cents > v_remaining_cents
    THEN
        RETURN jsonb_build_object('result', 'refund_exceeds_balance');
    END IF;

    v_key := 'boulio-topup-refund-' || p_request_id::text;

    INSERT INTO public.topup_refund_executions (
        request_id,
        order_id,
        admin_user_id,
        stripe_payment_intent_id,
        stripe_environment,
        amount_cents,
        reason,
        idempotency_key
    )
    VALUES (
        p_request_id,
        p_order_id,
        p_admin_user_id,
        p_payment_intent_id,
        p_environment,
        p_amount_cents,
        btrim(p_reason),
        v_key
    );

    RETURN jsonb_build_object(
        'result', 'prepared',
        'request_id', p_request_id,
        'execution_status', 'prepared',
        'idempotency_key', v_key,
        'submission_authorized', false
    );
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_topup_refund_execution(
    uuid, uuid, uuid, text, text, bigint, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.prepare_topup_refund_execution(
    uuid, uuid, uuid, text, text, bigint, text
) TO service_role;

COMMIT;
