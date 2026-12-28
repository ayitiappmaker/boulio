BEGIN;

CREATE FUNCTION public.commercial_resolve_agent_wallet(
    p_account_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_user_id uuid := auth.uid();
    v_wallet_id uuid;
BEGIN
    IF v_user_id IS NULL
       OR p_account_id IS NULL
       OR NOT public.commercial_has_access(
           p_account_id, false
       )
    THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED'
            USING ERRCODE = '42501';
    END IF;

    SELECT w.id
    INTO v_wallet_id
    FROM public.commercial_agents a
    JOIN public.commercial_memberships m
      ON m.id = a.membership_id
     AND m.account_id = a.operator_account_id
    JOIN public.commercial_wallets w
      ON w.agent_id = a.id
     AND w.account_id = a.operator_account_id
     AND w.wallet_type = 'agent'
     AND w.currency = 'USD'
    WHERE a.operator_account_id = p_account_id
      AND m.user_id = v_user_id
      AND m.role = 'agent'
      AND m.status = 'active'
      AND a.status = 'active';

    IF v_wallet_id IS NULL THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED'
            USING ERRCODE = '42501';
    END IF;

    RETURN v_wallet_id;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_resolve_agent_wallet(uuid)
FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.commercial_agent_dashboard_reporting(
    p_account_id uuid,
    p_start_at timestamptz,
    p_end_at timestamptz,
    p_timezone text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_agent_wallet_id uuid;
    v_environment text;
    v_result jsonb;
BEGIN
    v_agent_wallet_id :=
        public.commercial_resolve_agent_wallet(p_account_id);

    IF p_start_at IS NULL
       OR p_end_at IS NULL
       OR NOT isfinite(p_start_at)
       OR NOT isfinite(p_end_at)
       OR p_start_at >= p_end_at
       OR p_end_at - p_start_at > interval '367 days' THEN
        RAISE EXCEPTION 'INVALID_REPORTING_PERIOD'
            USING ERRCODE = '22023';
    END IF;

    IF p_timezone IS NULL OR NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_timezone_names
        WHERE name = p_timezone
    ) THEN
        RAISE EXCEPTION 'INVALID_REPORTING_TIMEZONE'
            USING ERRCODE = '22023';
    END IF;

    v_environment := CASE public.commercial_funding_environment()
        WHEN 'test' THEN 'preproduction'
        WHEN 'live' THEN 'production'
        ELSE NULL
    END;

    IF v_environment IS NULL THEN
        RAISE EXCEPTION 'REPORTING_ENVIRONMENT_UNAVAILABLE'
            USING ERRCODE = '22023';
    END IF;

    WITH financials AS (
        SELECT
            COUNT(*) AS completed_sales,
            COALESCE(SUM(t.selling_cents), 0) AS revenue_cents,
            COALESCE(SUM(t.purchase_cents), 0) AS purchase_cents,
            COALESCE(SUM(COALESCE(t.agent_margin_cents, t.business_margin_cents)), 0) AS gross_profit_cents
        FROM public.commercial_transactions t
        WHERE t.account_id = p_account_id
        AND t.wallet_id = v_agent_wallet_id
          AND t.supplier_environment = v_environment
          AND t.status = 'completed'
          AND t.completed_at >= p_start_at
          AND t.completed_at < p_end_at
    ),
    delivery AS (
        SELECT
            COUNT(*) AS total_transactions,
            COUNT(*) FILTER (
                WHERE t.status = 'completed'
            ) AS completed,
            COUNT(*) FILTER (
                WHERE t.status = 'failed'
            ) AS failed,
            COUNT(*) FILTER (
                WHERE t.status IN (
                    'reserved', 'processing', 'unresolved'
                )
            ) AS pending
        FROM public.commercial_transactions t
        WHERE t.account_id = p_account_id
        AND t.wallet_id = v_agent_wallet_id
          AND t.supplier_environment = v_environment
          AND t.created_at >= p_start_at
          AND t.created_at < p_end_at
    )
    SELECT jsonb_build_object(
        'account_id', p_account_id,
        'revenue_cents', f.revenue_cents,
        'purchase_cents', f.purchase_cents,
        'gross_profit_cents', f.gross_profit_cents,
        'completed_sales', f.completed_sales,
        'profit_margin_percent',
            ROUND(
                100.0 * f.gross_profit_cents
                / NULLIF(f.revenue_cents, 0), 2
            ),
        'total_transactions', d.total_transactions,
        'completed_transactions', d.completed,
        'failed_transactions', d.failed,
        'pending_transactions', d.pending,
        'delivery_success_percent',
            ROUND(
                100.0 * d.completed
                / NULLIF(d.completed + d.failed, 0), 2
            )
    )
    INTO v_result
    FROM financials f
    CROSS JOIN delivery d;

    v_result := v_result || jsonb_build_object(
        'sales_series', (
            SELECT COALESCE(
                jsonb_agg(
                    to_jsonb(d) ORDER BY d.bucket_start
                ),
                '[]'::jsonb
            )
            FROM (
                SELECT
                    (
                        date_trunc(
                            'day',
                            t.completed_at AT TIME ZONE p_timezone
                        ) AT TIME ZONE p_timezone
                    ) AS bucket_start,
                    SUM(t.selling_cents) AS revenue_cents,
                    SUM(COALESCE(t.agent_margin_cents, t.business_margin_cents)) AS gross_profit_cents
                FROM public.commercial_transactions t
                WHERE t.account_id = p_account_id
        AND t.wallet_id = v_agent_wallet_id
                  AND t.supplier_environment = v_environment
                  AND t.status = 'completed'
                  AND t.completed_at >= p_start_at
                  AND t.completed_at < p_end_at
                GROUP BY 1
            ) d
        ),
        'recent_transactions', (
            SELECT COALESCE(
                jsonb_agg(
                    to_jsonb(r)
                    ORDER BY r.created_at DESC, r.transaction_id DESC
                ),
                '[]'::jsonb
            )
            FROM (
                SELECT
                    t.id AS transaction_id,
                    t.created_at,
                    t.product_name,
                    t.selling_cents,
                    CASE WHEN t.status = 'completed'
                        THEN COALESCE(t.agent_margin_cents, t.business_margin_cents)
                        ELSE NULL
                    END AS gross_profit_cents,
                    t.status
                FROM public.commercial_transactions t
                WHERE t.account_id = p_account_id
        AND t.wallet_id = v_agent_wallet_id
                  AND t.supplier_environment = v_environment
                  AND t.created_at >= p_start_at
                  AND t.created_at < p_end_at
                ORDER BY t.created_at DESC, t.id DESC
                LIMIT 5
            ) r
        )
    );

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_agent_dashboard_reporting(
        uuid, timestamptz, timestamptz, text
    )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_agent_dashboard_reporting(
        uuid, timestamptz, timestamptz, text
    )
TO authenticated;

CREATE OR REPLACE FUNCTION public.commercial_transaction_history(
  p_account_id uuid,
  p_page_size integer DEFAULT 20,
  p_before_created_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
)
RETURNS TABLE (
  transaction_id uuid,
  created_at timestamptz,
  carrier text,
  product_name text,
  recipient_phone_masked text,
  selling_cents bigint,
  status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_owner boolean;
  v_agent_wallet_id uuid;
BEGIN
  IF p_account_id IS NULL
     OR NOT public.commercial_has_access(p_account_id, false) THEN
    RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED' USING ERRCODE = '42501';
  END IF;

  SELECT m.role = 'owner' INTO v_is_owner
  FROM public.commercial_memberships m
  WHERE m.account_id = p_account_id
    AND m.user_id = auth.uid()
    AND m.status = 'active';

  IF v_is_owner IS NOT TRUE THEN
    v_agent_wallet_id :=
      public.commercial_resolve_agent_wallet(p_account_id);
  END IF;

  IF p_page_size IS NULL OR p_page_size < 1 OR p_page_size > 50
     OR (p_before_created_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'INVALID_HISTORY_PAGE' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    t.id,
    t.created_at,
    t.carrier,
    t.product_name,
    left(t.recipient_phone, 4) || '******' || right(t.recipient_phone, 2),
    t.selling_cents,
    t.status
  FROM public.commercial_transactions t
  WHERE t.account_id = p_account_id
    AND (
      v_is_owner
      OR t.wallet_id = v_agent_wallet_id
    )
    AND (
      p_before_created_at IS NULL
      OR (t.created_at, t.id) < (p_before_created_at, p_before_id)
    )
  ORDER BY t.created_at DESC, t.id DESC
  LIMIT p_page_size + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.commercial_transaction_history(
  uuid, integer, timestamptz, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.commercial_transaction_history(
  uuid, integer, timestamptz, uuid
) TO authenticated, service_role;

COMMIT;
