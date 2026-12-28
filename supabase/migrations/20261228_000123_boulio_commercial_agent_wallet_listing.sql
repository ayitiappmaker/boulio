BEGIN;

CREATE FUNCTION public.commercial_get_agent_wallet_balances(
    p_account_id uuid,
    p_agent_ids uuid[]
)
RETURNS TABLE (
    agent_id uuid,
    currency text,
    available_cents bigint,
    reserved_cents bigint,
    deficit_cents bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF p_account_id IS NULL
       OR NOT public.commercial_has_access(p_account_id, true)
       OR NOT EXISTS (
           SELECT 1
           FROM public.commercial_accounts a
           WHERE a.id = p_account_id
             AND a.account_type = 'operator'
             AND a.status = 'active'
       )
    THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_agent_ids IS NULL
       OR cardinality(p_agent_ids) > 25
       OR array_position(p_agent_ids, NULL::uuid) IS NOT NULL
    THEN
        RAISE EXCEPTION 'INVALID_AGENT_WALLET_REQUEST';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM unnest(p_agent_ids) AS requested(id)
        WHERE NOT EXISTS (
            SELECT 1
            FROM public.commercial_agents a
            WHERE a.id = requested.id
              AND a.operator_account_id = p_account_id
        )
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    RETURN QUERY
    SELECT
        a.id,
        'USD'::text,
        COALESCE(w.available_cents, 0::bigint),
        COALESCE(w.reserved_cents, 0::bigint),
        COALESCE(w.deficit_cents, 0::bigint)
    FROM public.commercial_agents a
    LEFT JOIN public.commercial_wallets w
        ON w.account_id = a.operator_account_id
       AND w.agent_id = a.id
       AND w.wallet_type = 'agent'
       AND w.currency = 'USD'
    WHERE a.operator_account_id = p_account_id
      AND a.id = ANY(p_agent_ids);
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_agent_wallet_balances(uuid, uuid[])
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_agent_wallet_balances(uuid, uuid[])
TO authenticated;

COMMIT;
