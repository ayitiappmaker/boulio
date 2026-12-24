BEGIN;

CREATE TABLE public.commercial_refund_executions (
    request_id uuid PRIMARY KEY
        REFERENCES public.commercial_refund_requests(id)
        ON DELETE RESTRICT,

    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id)
        ON DELETE RESTRICT,

    funding_id uuid NOT NULL
        REFERENCES public.commercial_credit_fundings(id)
        ON DELETE RESTRICT,

    admin_user_id uuid NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    stripe_environment text NOT NULL
        CHECK (stripe_environment IN ('test', 'live')),

    stripe_payment_intent_id text NOT NULL,

    amount_cents bigint NOT NULL
        CHECK (amount_cents > 0),

    idempotency_key text NOT NULL UNIQUE,

    stripe_refund_id text,

    execution_status text NOT NULL DEFAULT 'prepared'
        CHECK (execution_status IN (
            'prepared',
            'submitting',
            'pending',
            'outcome_unknown',
            'reconciliation_required',
            'reconciled',
            'failed'
        )),

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CHECK (
        idempotency_key =
            'boulio-commercial-refund-' || request_id::text
    ),

    CHECK (
        execution_status <> 'reconciled'
        OR stripe_refund_id IS NOT NULL
    ),

    UNIQUE (stripe_environment, stripe_refund_id)
);

CREATE UNIQUE INDEX commercial_refund_execution_one_unresolved
ON public.commercial_refund_executions(account_id)
WHERE execution_status NOT IN ('reconciled', 'failed');

ALTER TABLE public.commercial_refund_executions
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.commercial_refund_executions
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.commercial_refund_executions
TO service_role;


CREATE OR REPLACE FUNCTION public.commercial_assert_spending_allowed(
    p_account_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF p_account_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_COMMERCIAL_ACCOUNT';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCOUNT_UNAVAILABLE';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.commercial_funding_disputes d
        JOIN public.commercial_credit_fundings f
          ON f.id = d.funding_id
        WHERE f.account_id = p_account_id
          AND (
              d.status = 'open'
              OR d.reconciliation_status = 'pending'
          )
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_DISPUTE_RESTRICTION';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND wallet_type = 'business'
          AND deficit_cents > 0
    ) THEN
        RAISE EXCEPTION 'OUTSTANDING_BUSINESS_DEFICIT';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.commercial_refund_executions
        WHERE account_id = p_account_id
          AND execution_status NOT IN (
              'reconciled', 'failed'
          )
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_REFUND_RESTRICTION';
    END IF;
END;
$function$;

COMMIT;
