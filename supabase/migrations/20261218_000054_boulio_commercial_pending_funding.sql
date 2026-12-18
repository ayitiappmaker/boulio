BEGIN;

CREATE FUNCTION public.commercial_get_pending_funding(
    p_account_id uuid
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
    WHERE account_id = p_account_id
      AND status = 'pending';

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    IF v_funding.created_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_ALREADY_PENDING';
    END IF;

    RETURN public.commercial_get_funding_status(
        p_account_id,
        v_funding.id
    ) || jsonb_build_object(
        'request_id', v_funding.request_id
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_pending_funding(uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_pending_funding(uuid)
TO authenticated;

COMMIT;
