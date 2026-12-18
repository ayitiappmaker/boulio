BEGIN;

CREATE FUNCTION public.commercial_cancel_funding(
    p_funding_id uuid,
    p_account_id uuid,
    p_user_id uuid,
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
BEGIN
    IF current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    SELECT *
    INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
    FOR UPDATE;

    IF p_payment_intent_id IS NULL
       OR p_payment_intent_id !~ '^pi_[A-Za-z0-9]+$'
       OR v_funding.account_id IS DISTINCT FROM p_account_id
       OR v_funding.created_by IS DISTINCT FROM p_user_id
       OR v_funding.stripe_payment_intent_id
          IS DISTINCT FROM p_payment_intent_id
       OR v_funding.total_cents
          IS DISTINCT FROM p_amount_cents
       OR v_funding.currency
          IS DISTINCT FROM p_currency
       OR p_environment IS DISTINCT FROM 'test'
       OR v_funding.stripe_environment
          IS DISTINCT FROM p_environment
    THEN
        RAISE EXCEPTION 'FUNDING_CANCELLATION_MISMATCH';
    END IF;

    IF v_funding.credited_at IS NOT NULL
       OR v_funding.credited_ledger_id IS NOT NULL
       OR EXISTS (
           SELECT 1
           FROM public.commercial_credit_ledger
           WHERE operation_id = p_funding_id
       )
    THEN
        RAISE EXCEPTION 'CREDITED_FUNDING_CANNOT_CANCEL';
    END IF;

    IF v_funding.status = 'canceled' THEN
        RETURN v_funding.id;
    END IF;

    IF v_funding.status <> 'pending' THEN
        RAISE EXCEPTION 'INVALID_FUNDING_STATUS';
    END IF;

    UPDATE public.commercial_credit_fundings
    SET status = 'canceled',
        updated_at = now()
    WHERE id = p_funding_id;

    RETURN p_funding_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_cancel_funding(
        uuid, uuid, uuid, text, bigint, text, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_cancel_funding(
        uuid, uuid, uuid, text, bigint, text, text
    )
TO service_role;

COMMIT;
