BEGIN;

CREATE FUNCTION public.commercial_ensure_wallet(
    p_account_id uuid,
    p_agent_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_wallet_id uuid;
    v_account_type text;
BEGIN
    SELECT account_type
    INTO v_account_type
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'COMMERCIAL_ACCOUNT_UNAVAILABLE';
    END IF;

    IF p_agent_id IS NULL THEN

        INSERT INTO public.commercial_wallets (
            account_id,
            wallet_type
        )
        VALUES (
            p_account_id,
            'business'
        )
        ON CONFLICT (account_id)
        WHERE wallet_type = 'business'
        DO NOTHING;

        SELECT id
        INTO STRICT v_wallet_id
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND wallet_type = 'business';

    ELSE

        IF v_account_type <> 'operator' THEN
            RAISE EXCEPTION
                'OPERATOR_ACCOUNT_REQUIRED';
        END IF;

        PERFORM 1
        FROM public.commercial_agents a
        JOIN public.commercial_memberships m
          ON m.id = a.membership_id
         AND m.account_id = a.operator_account_id
        WHERE a.id = p_agent_id
          AND a.operator_account_id = p_account_id
          AND a.status = 'active'
          AND m.status = 'active'
          AND m.role = 'agent'
        FOR SHARE OF a, m;

        IF NOT FOUND THEN
            RAISE EXCEPTION
                'COMMERCIAL_AGENT_UNAVAILABLE';
        END IF;

        INSERT INTO public.commercial_wallets (
            account_id,
            agent_id,
            wallet_type
        )
        VALUES (
            p_account_id,
            p_agent_id,
            'agent'
        )
        ON CONFLICT (agent_id)
        WHERE wallet_type = 'agent'
        DO NOTHING;

        SELECT id
        INTO STRICT v_wallet_id
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND agent_id = p_agent_id
          AND wallet_type = 'agent';

    END IF;

    RETURN v_wallet_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_ensure_wallet(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
