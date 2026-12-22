BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_get_wallet_balance(
    p_account_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id uuid;
    v_role text;
    v_agent_id uuid;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_restricted boolean;
BEGIN
    v_user_id := auth.uid();

    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF p_account_id IS NULL
       OR NOT public.commercial_has_access(
           p_account_id, false
       )
    THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    SELECT role
    INTO STRICT v_role
    FROM public.commercial_memberships
    WHERE account_id = p_account_id
      AND user_id = v_user_id
      AND status = 'active';

    IF v_role = 'owner' THEN

        SELECT *
        INTO v_wallet
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND wallet_type = 'business';

    ELSIF v_role = 'agent' THEN

        SELECT a.id
        INTO STRICT v_agent_id
        FROM public.commercial_agents a
        JOIN public.commercial_memberships m
          ON m.id = a.membership_id
         AND m.account_id = a.operator_account_id
        WHERE a.operator_account_id = p_account_id
          AND m.user_id = v_user_id
          AND m.status = 'active'
          AND a.status = 'active';

        SELECT *
        INTO v_wallet
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND wallet_type = 'business';

    ELSE
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    SELECT
        EXISTS (
            SELECT 1
            FROM public.commercial_funding_disputes d
            JOIN public.commercial_credit_fundings f
              ON f.id = d.funding_id
            WHERE f.account_id = p_account_id
              AND (
                  d.status = 'open'
                  OR d.reconciliation_status = 'pending'
              )
        )
        OR EXISTS (
            SELECT 1
            FROM public.commercial_wallets
            WHERE account_id = p_account_id
              AND wallet_type = 'business'
              AND deficit_cents > 0
        )
        OR COALESCE(v_wallet.deficit_cents, 0) > 0
    INTO v_restricted;

    RETURN jsonb_build_object(
        'account_id', p_account_id,
        'membership_role', v_role,
        'currency', 'USD',
        'available_cents',
            COALESCE(v_wallet.available_cents, 0),
        'reserved_cents',
            CASE WHEN v_role = 'owner'
                THEN COALESCE(v_wallet.reserved_cents, 0)
                ELSE 0
            END,
        'deficit_cents',
            CASE WHEN v_role = 'owner'
                THEN COALESCE(v_wallet.deficit_cents, 0)
                ELSE 0
            END,
        'spending_restricted', v_restricted,
        'can_fund',
            v_role = 'owner'
            AND current_database() = 'boulio_sandbox'
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_wallet_balance(uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_wallet_balance(uuid)
TO authenticated;

COMMIT;
