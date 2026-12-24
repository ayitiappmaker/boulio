BEGIN;

CREATE FUNCTION public.cancel_prepared_topup_refund(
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
    v_order_id uuid;
    v_request public.topup_refund_executions%ROWTYPE;
BEGIN
    IF p_request_id IS NULL
        OR p_admin_user_id IS NULL
        OR p_environment IS NULL
        OR p_environment NOT IN ('test', 'live')
    THEN
        RETURN jsonb_build_object(
            'result', 'invalid_request'
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM auth.users
        WHERE id = p_admin_user_id
    ) THEN
        RETURN jsonb_build_object(
            'result', 'invalid_actor'
        );
    END IF;

    SELECT order_id
    INTO v_order_id
    FROM public.topup_refund_executions
    WHERE request_id = p_request_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'result', 'request_not_found'
        );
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
        RETURN jsonb_build_object(
            'result', 'request_not_found'
        );
    END IF;

    IF v_request.stripe_environment
        IS DISTINCT FROM p_environment
    THEN
        RETURN jsonb_build_object(
            'result', 'environment_mismatch'
        );
    END IF;

    IF v_request.execution_status <> 'prepared'
        OR v_request.stripe_refund_id IS NOT NULL
    THEN
        RETURN jsonb_build_object(
            'result', 'cancellation_not_permitted',
            'execution_status', v_request.execution_status
        );
    END IF;

    UPDATE public.topup_refund_executions
    SET execution_status = 'failed',
        updated_at = now()
    WHERE request_id = p_request_id;

    RETURN jsonb_build_object(
        'result', 'canceled_before_submission',
        'request_id', p_request_id,
        'order_id', v_order_id,
        'execution_status', 'failed',
        'canceled_by', p_admin_user_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_prepared_topup_refund(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.cancel_prepared_topup_refund(
    uuid, uuid, text
) TO service_role;

COMMIT;
