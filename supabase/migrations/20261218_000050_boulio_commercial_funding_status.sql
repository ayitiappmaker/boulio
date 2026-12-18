BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_get_funding_status(
    p_account_id uuid,
    p_funding_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_funding public.commercial_credit_fundings%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL
       OR public.commercial_has_access(
           p_account_id, true
       ) IS NOT TRUE
    THEN
        RAISE EXCEPTION 'FUNDING_ACCESS_DENIED';
    END IF;

    SELECT *
    INTO v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
      AND account_id = p_account_id
      AND created_by = auth.uid();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FUNDING_NOT_FOUND';
    END IF;

    RETURN jsonb_build_object(
        'funding_id', v_funding.id,
        'account_id', v_funding.account_id,
        'status', v_funding.status,
        'currency', v_funding.currency,
        'credit_cents', v_funding.credit_cents,
        'fee_cents', v_funding.fee_cents,
        'total_cents', v_funding.total_cents,
        'payment_bound',
            v_funding.stripe_payment_intent_id IS NOT NULL,
        'credited_at', v_funding.credited_at
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_funding_status(uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_funding_status(uuid, uuid)
TO authenticated;

COMMIT;
