BEGIN;

CREATE FUNCTION public.commercial_set_agent_status(
    p_account_id uuid,
    p_agent_id uuid,
    p_status text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_agent public.commercial_agents%ROWTYPE;
    v_membership public.commercial_memberships%ROWTYPE;
BEGIN
    IF p_account_id IS NULL
       OR p_agent_id IS NULL
       OR p_status IS NULL
       OR p_status NOT IN ('active', 'suspended') THEN
        RAISE EXCEPTION 'INVALID_AGENT_STATUS'
            USING ERRCODE = '22023';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts a
    WHERE a.id = p_account_id
      AND a.account_type = 'operator'
      AND a.status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'
            USING ERRCODE = '42501';
    END IF;

    PERFORM 1
    FROM public.commercial_memberships m
    WHERE m.account_id = p_account_id
      AND m.user_id = auth.uid()
      AND m.role = 'owner'
      AND m.status = 'active'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'
            USING ERRCODE = '42501';
    END IF;

    SELECT *
    INTO v_agent
    FROM public.commercial_agents
    WHERE id = p_agent_id
      AND operator_account_id = p_account_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE'
            USING ERRCODE = '42501';
    END IF;

    SELECT *
    INTO v_membership
    FROM public.commercial_memberships
    WHERE id = v_agent.membership_id
      AND account_id = p_account_id
      AND role = 'agent'
      AND account_type = 'operator'
    FOR UPDATE;

    IF NOT FOUND
       OR v_membership.status IS DISTINCT FROM v_agent.status THEN
        RAISE EXCEPTION 'AGENT_MEMBERSHIP_STATE_MISMATCH'
            USING ERRCODE = '23514';
    END IF;

    IF v_agent.status = p_status THEN
        RETURN p_status;
    END IF;

    IF v_agent.status = 'pending'
       AND p_status = 'suspended' THEN
        RAISE EXCEPTION 'INVALID_AGENT_STATUS_TRANSITION'
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.commercial_memberships
    SET status = p_status
    WHERE id = v_membership.id;

    UPDATE public.commercial_agents
    SET status = p_status
    WHERE id = v_agent.id;

    RETURN p_status;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_set_agent_status(uuid, uuid, text)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_set_agent_status(uuid, uuid, text)
TO authenticated;

COMMIT;
