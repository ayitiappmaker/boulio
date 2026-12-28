BEGIN;

CREATE TABLE public.commercial_exchange_rates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id)
        ON DELETE RESTRICT,
    currency text NOT NULL
        CHECK (currency IN ('HTG','DOP','BRL','CLP','CAD')),
    rate numeric(18,6) NOT NULL
        CHECK (rate > 0 AND rate < 'Infinity'::numeric),
    effective_date date NOT NULL,
    created_by uuid NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.commercial_agents
    ADD CONSTRAINT commercial_agents_operator_id_unique
    UNIQUE (operator_account_id, id);

CREATE TABLE public.commercial_agent_exchange_rates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operator_account_id uuid NOT NULL,
    agent_id uuid NOT NULL,
    currency text NOT NULL
        CHECK (currency IN ('HTG','DOP','BRL','CLP','CAD')),
    rate numeric(18,6),
    effective_date date NOT NULL,
    created_by uuid NOT NULL
        REFERENCES auth.users(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),

    FOREIGN KEY (operator_account_id, agent_id)
        REFERENCES public.commercial_agents(operator_account_id, id)
        ON DELETE RESTRICT,

    CHECK (
        rate IS NULL OR
        (rate > 0 AND rate < 'Infinity'::numeric)
    )
);

CREATE INDEX commercial_exchange_rates_lookup_idx
    ON public.commercial_exchange_rates
    (operator_account_id, currency,
     effective_date DESC, created_at DESC, id DESC);

CREATE INDEX commercial_agent_exchange_rates_lookup_idx
    ON public.commercial_agent_exchange_rates
    (operator_account_id, agent_id, currency,
     effective_date DESC, created_at DESC, id DESC);

ALTER TABLE public.commercial_exchange_rates
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.commercial_agent_exchange_rates
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_exchange_rates,
    public.commercial_agent_exchange_rates
FROM PUBLIC, anon, authenticated, service_role;


CREATE FUNCTION public.commercial_set_exchange_rate(
    p_account_id uuid,
    p_currency text,
    p_rate numeric,
    p_effective_date date
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id uuid;
BEGIN
    PERFORM 1
    FROM public.commercial_accounts a
    JOIN public.commercial_memberships m
        ON m.account_id = a.id
    WHERE a.id = p_account_id
        AND a.account_type = 'operator'
        AND a.status = 'active'
        AND m.user_id = auth.uid()
        AND m.role = 'owner'
        AND m.status = 'active'
    FOR SHARE OF a, m;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'
            USING ERRCODE = '42501';
    END IF;

    IF p_currency IS NULL
        OR p_currency NOT IN ('HTG','DOP','BRL','CLP','CAD')
        OR p_rate IS NULL
        OR NOT (p_rate > 0 AND p_rate < 1000000000000)
        OR p_rate <> round(p_rate, 6)
        OR p_effective_date IS NULL
        OR NOT isfinite(p_effective_date)
    THEN
        RAISE EXCEPTION 'INVALID_EXCHANGE_RATE'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.commercial_exchange_rates (
        operator_account_id,
        currency,
        rate,
        effective_date,
        created_by
    )
    VALUES (
        p_account_id,
        p_currency,
        p_rate,
        p_effective_date,
        auth.uid()
    )
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;

CREATE FUNCTION public.commercial_set_agent_exchange_rate(
    p_account_id uuid,
    p_agent_id uuid,
    p_rate numeric,
    p_effective_date date
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id uuid;
    v_currency text;
BEGIN
    PERFORM 1
    FROM public.commercial_accounts a
    JOIN public.commercial_memberships m
        ON m.account_id = a.id
    WHERE a.id = p_account_id
        AND a.account_type = 'operator'
        AND a.status = 'active'
        AND m.user_id = auth.uid()
        AND m.role = 'owner'
        AND m.status = 'active'
    FOR SHARE OF a, m;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'
            USING ERRCODE = '42501';
    END IF;

    SELECT operating_currency INTO v_currency
    FROM public.commercial_agents
    WHERE id = p_agent_id
        AND operator_account_id = p_account_id
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_AGENT_UNAVAILABLE'
            USING ERRCODE = '42501';
    END IF;

    IF v_currency NOT IN ('HTG','DOP','BRL','CLP','CAD')
        OR p_effective_date IS NULL
        OR NOT isfinite(p_effective_date)
        OR (
            p_rate IS NOT NULL AND (
                NOT (p_rate > 0 AND p_rate < 1000000000000)
                OR p_rate <> round(p_rate, 6)
            )
        )
    THEN
        RAISE EXCEPTION 'INVALID_EXCHANGE_RATE'
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.commercial_agent_exchange_rates (
        operator_account_id,
        agent_id,
        currency,
        rate,
        effective_date,
        created_by
    )
    VALUES (
        p_account_id,
        p_agent_id,
        v_currency,
        p_rate,
        p_effective_date,
        auth.uid()
    )
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_set_exchange_rate(uuid, text, numeric, date),
    public.commercial_set_agent_exchange_rate(uuid, uuid, numeric, date)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_set_exchange_rate(uuid, text, numeric, date),
    public.commercial_set_agent_exchange_rate(uuid, uuid, numeric, date)
TO authenticated;


CREATE FUNCTION public.commercial_get_effective_exchange_rate(
    p_account_id uuid,
    p_agent_id uuid,
    p_effective_date date DEFAULT CURRENT_DATE
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_currency text;
    v_rate numeric;
    v_rate_id uuid;
    v_rate_date date;
    v_source text;
BEGIN
    SELECT ag.operating_currency
    INTO v_currency
    FROM public.commercial_agents ag
    JOIN public.commercial_accounts a
        ON a.id = ag.operator_account_id
    JOIN public.commercial_memberships m
        ON m.account_id = a.id
    WHERE a.id = p_account_id
        AND a.account_type = 'operator'
        AND a.status = 'active'
        AND ag.id = p_agent_id
        AND m.user_id = auth.uid()
        AND m.status = 'active'
        AND (
            m.role = 'owner'
            OR (
                m.role = 'agent'
                AND m.id = ag.membership_id
                AND ag.status = 'active'
            )
        );

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED'
            USING ERRCODE = '42501';
    END IF;

    IF p_effective_date IS NULL
        OR NOT isfinite(p_effective_date)
    THEN
        RAISE EXCEPTION 'INVALID_EFFECTIVE_DATE'
            USING ERRCODE = '22023';
    END IF;

    IF v_currency = 'USD' THEN
        RETURN jsonb_build_object(
            'agent_id', p_agent_id,
            'base_currency', 'USD',
            'currency', 'USD',
            'rate', 1,
            'source', 'identity',
            'rate_id', NULL,
            'effective_date', NULL
        );
    END IF;

    SELECT id, rate, effective_date
    INTO v_rate_id, v_rate, v_rate_date
    FROM public.commercial_agent_exchange_rates
    WHERE operator_account_id = p_account_id
        AND agent_id = p_agent_id
        AND currency = v_currency
        AND effective_date <= p_effective_date
    ORDER BY effective_date DESC, created_at DESC, id DESC
    LIMIT 1;

    IF v_rate IS NOT NULL THEN
        v_source := 'agent_override';
    ELSE
        SELECT id, rate, effective_date
        INTO v_rate_id, v_rate, v_rate_date
        FROM public.commercial_exchange_rates
        WHERE operator_account_id = p_account_id
            AND currency = v_currency
            AND effective_date <= p_effective_date
        ORDER BY effective_date DESC, created_at DESC, id DESC
        LIMIT 1;

        IF v_rate IS NOT NULL THEN
            v_source := 'operator_default';
        ELSE
            v_source := 'unavailable';
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'agent_id', p_agent_id,
        'base_currency', 'USD',
        'currency', v_currency,
        'rate', v_rate,
        'source', v_source,
        'rate_id', v_rate_id,
        'effective_date', v_rate_date
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_effective_exchange_rate(uuid, uuid, date)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_effective_exchange_rate(uuid, uuid, date)
TO authenticated;


CREATE FUNCTION public.commercial_list_exchange_rates(
    p_account_id uuid,
    p_effective_date date DEFAULT CURRENT_DATE
)
RETURNS TABLE (
    currency text,
    rate numeric,
    rate_id uuid,
    effective_date date,
    updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_accounts a
        JOIN public.commercial_memberships m
            ON m.account_id = a.id
        WHERE a.id = p_account_id
            AND a.account_type = 'operator'
            AND a.status = 'active'
            AND m.user_id = auth.uid()
            AND m.role = 'owner'
            AND m.status = 'active'
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'
            USING ERRCODE = '42501';
    END IF;

    IF p_effective_date IS NULL
        OR NOT isfinite(p_effective_date)
    THEN
        RAISE EXCEPTION 'INVALID_EFFECTIVE_DATE'
            USING ERRCODE = '22023';
    END IF;

    RETURN QUERY
    SELECT
        c.code,
        r.rate,
        r.id,
        r.effective_date,
        r.created_at
    FROM (
        VALUES
            ('HTG'::text),
            ('DOP'::text),
            ('BRL'::text),
            ('CLP'::text),
            ('CAD'::text)
    ) AS c(code)
    LEFT JOIN LATERAL (
        SELECT
            er.rate,
            er.id,
            er.effective_date,
            er.created_at
        FROM public.commercial_exchange_rates er
        WHERE er.operator_account_id = p_account_id
            AND er.currency = c.code
            AND er.effective_date <= p_effective_date
        ORDER BY
            er.effective_date DESC,
            er.created_at DESC,
            er.id DESC
        LIMIT 1
    ) r ON true;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_list_exchange_rates(uuid, date)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_list_exchange_rates(uuid, date)
TO authenticated;

COMMIT;
