BEGIN;

CREATE FUNCTION public.commercial_get_ranged_quote(
    p_user_id uuid,
    p_authorization_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_auth public.commercial_ranged_authorizations%ROWTYPE;
    v_carrier text;
    v_show_purchase boolean := false;
    v_available boolean := false;
BEGIN
    SELECT *
    INTO v_auth
    FROM public.commercial_ranged_authorizations
    WHERE id = p_authorization_id;

    IF NOT FOUND
        OR p_user_id IS NULL
        OR v_auth.created_by IS DISTINCT FROM p_user_id
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_accounts a
        JOIN public.commercial_memberships m
            ON m.account_id = a.id
        WHERE a.id = v_auth.account_id
            AND a.status = 'active'
            AND m.user_id = p_user_id
            AND m.status = 'active'
            AND (
                (
                    v_auth.agent_id IS NULL
                    AND m.role = 'owner'
                )
                OR (
                    v_auth.agent_id IS NOT NULL
                    AND m.role = 'agent'
                    AND a.account_type = 'operator'
                    AND EXISTS (
                        SELECT 1
                        FROM public.commercial_agents ag
                        WHERE ag.id = v_auth.agent_id
                            AND ag.membership_id = m.id
                            AND ag.operator_account_id = a.id
                            AND ag.status = 'active'
                    )
                )
            )
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    SELECT carrier
    INTO STRICT v_carrier
    FROM public.commercial_supplier_ranged_products
    WHERE id = v_auth.ranged_product_id;

    v_show_purchase :=
        v_auth.agent_id IS NULL
        OR EXISTS (
            SELECT 1
            FROM public.commercial_operator_pricing_settings
            WHERE account_id = v_auth.account_id
                AND show_operator_profit_to_agents = true
        );

    v_available :=
        v_auth.status = 'authorized'
        AND v_auth.expires_at IS NOT NULL
        AND v_auth.expires_at > pg_catalog.clock_timestamp();

    RETURN jsonb_build_object(
        'authorization_id', v_auth.id,
        'status', v_auth.status,
        'quote_available', v_available,
        'carrier', v_carrier,
        'recipient_phone', v_auth.recipient_phone,
        'source_amount_cents', v_auth.source_amount_cents,
        'recipient_htg', CASE
            WHEN v_available THEN v_auth.recipient_htg
            ELSE NULL END,
        'selling_cents', CASE
            WHEN v_available THEN v_auth.selling_cents
            ELSE NULL END,
        'purchase_cents', CASE
            WHEN v_available AND v_show_purchase
            THEN v_auth.purchase_cents
            ELSE NULL END,
        'expires_at', v_auth.expires_at,
        'currency', 'USD',
        'recipient_currency', 'HTG'
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_ranged_quote(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_ranged_quote(uuid, uuid)
TO service_role;

COMMIT;
