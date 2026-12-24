BEGIN;

CREATE TABLE public.commercial_agent_visibility_audit (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id),

    actor_user_id uuid NOT NULL,

    previous_visibility boolean NOT NULL,

    current_visibility boolean NOT NULL,

    created_at timestamptz NOT NULL DEFAULT now(),

    CHECK (previous_visibility <> current_visibility)
);

ALTER TABLE public.commercial_agent_visibility_audit
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_agent_visibility_audit
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
    public.commercial_agent_visibility_audit
TO service_role;

CREATE INDEX commercial_agent_visibility_audit_account_idx
    ON public.commercial_agent_visibility_audit (
        account_id, created_at DESC
    );


CREATE FUNCTION public.commercial_get_agent_profit_visibility(
    p_account_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_visible boolean;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_accounts
        WHERE id = p_account_id
          AND status = 'active'
          AND account_type = 'operator'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    SELECT show_operator_profit_to_agents
    INTO v_visible
    FROM public.commercial_operator_pricing_settings
    WHERE account_id = p_account_id;

    RETURN jsonb_build_object(
        'account_id', p_account_id,
        'show_operator_profit_to_agents',
        COALESCE(v_visible, false)
    );
END;
$function$;


CREATE FUNCTION public.commercial_set_agent_profit_visibility(
    p_account_id uuid,
    p_visible boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_previous boolean;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_visible IS NULL THEN
        RAISE EXCEPTION 'INVALID_VISIBILITY';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
      AND account_type = 'operator'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    SELECT show_operator_profit_to_agents
    INTO v_previous
    FROM public.commercial_operator_pricing_settings
    WHERE account_id = p_account_id
    FOR UPDATE;

    v_previous := COALESCE(v_previous, false);

    IF v_previous IS DISTINCT FROM p_visible THEN

        INSERT INTO public.commercial_operator_pricing_settings (
            account_id,
            show_operator_profit_to_agents
        )
        VALUES (
            p_account_id,
            p_visible
        )
        ON CONFLICT (account_id)
        DO UPDATE SET
            show_operator_profit_to_agents = EXCLUDED.show_operator_profit_to_agents,
            updated_at = now();

        INSERT INTO public.commercial_agent_visibility_audit (
            account_id,
            actor_user_id,
            previous_visibility,
            current_visibility
        )
        VALUES (
            p_account_id,
            auth.uid(),
            v_previous,
            p_visible
        );

    END IF;

    RETURN jsonb_build_object(
        'account_id', p_account_id,
        'show_operator_profit_to_agents', p_visible,
        'changed', v_previous IS DISTINCT FROM p_visible
    );
END;
$function$;


REVOKE ALL ON FUNCTION
    public.commercial_get_agent_profit_visibility(uuid),
    public.commercial_set_agent_profit_visibility(uuid, boolean)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_agent_profit_visibility(uuid),
    public.commercial_set_agent_profit_visibility(uuid, boolean)
TO authenticated;

COMMIT;
