BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_dashboard_reporting(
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
    v_environment text;
    v_result jsonb;
BEGIN
    IF auth.uid() IS NULL
       OR p_account_id IS NULL
       OR public.commercial_has_access(
           p_account_id, true
       ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED'
            USING ERRCODE = '42501';
    END IF;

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
            COALESCE(SUM(
                CASE WHEN t.boulio_wholesale_cents IS NOT NULL
                    THEN t.purchase_cents
                    ELSE t.selling_cents
                END
            ), 0) AS revenue_cents,
            COALESCE(SUM(COALESCE(t.boulio_wholesale_cents, t.purchase_cents)), 0) AS purchase_cents,
            COALESCE(SUM(COALESCE(t.operator_margin_cents, t.business_margin_cents)), 0) AS gross_profit_cents
        FROM public.commercial_transactions t
        WHERE t.account_id = p_account_id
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
                    SUM(
                CASE WHEN t.boulio_wholesale_cents IS NOT NULL
                    THEN t.purchase_cents
                    ELSE t.selling_cents
                END
            ) AS revenue_cents,
                    SUM(COALESCE(t.operator_margin_cents, t.business_margin_cents)) AS gross_profit_cents
                FROM public.commercial_transactions t
                WHERE t.account_id = p_account_id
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
                    CASE
                        WHEN t.boulio_wholesale_cents IS NOT NULL
                            THEN t.purchase_cents
                        ELSE t.selling_cents
                    END AS selling_cents,
                    CASE WHEN t.status = 'completed'
                        THEN COALESCE(
                            t.operator_margin_cents,
                            t.business_margin_cents
                        )
                        ELSE NULL
                    END AS gross_profit_cents,
                    t.status
                FROM public.commercial_transactions t
                WHERE t.account_id = p_account_id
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
    public.commercial_dashboard_reporting(
        uuid, timestamptz, timestamptz, text
    )
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_dashboard_reporting(
        uuid, timestamptz, timestamptz, text
    )
TO authenticated;

COMMIT;
