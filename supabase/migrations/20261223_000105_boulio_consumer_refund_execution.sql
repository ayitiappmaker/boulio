BEGIN;

CREATE TABLE public.topup_refund_executions (
    request_id uuid PRIMARY KEY,

    order_id uuid NOT NULL
        REFERENCES public.topup_orders(id)
        ON DELETE RESTRICT,

    admin_user_id uuid NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    stripe_payment_intent_id text NOT NULL,

    stripe_environment text NOT NULL
        CHECK (stripe_environment IN ('test', 'live')),

    amount_cents bigint NOT NULL
        CHECK (amount_cents > 0),

    reason text NOT NULL
        CHECK (char_length(btrim(reason)) BETWEEN 5 AND 500),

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

    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX topup_refund_one_unresolved_execution
    ON public.topup_refund_executions(order_id)
    WHERE execution_status NOT IN ('reconciled', 'failed');

CREATE UNIQUE INDEX topup_refund_execution_stripe_id
    ON public.topup_refund_executions(
        stripe_environment,
        stripe_refund_id
    )
    WHERE stripe_refund_id IS NOT NULL;

ALTER TABLE public.topup_refund_executions
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.topup_refund_executions
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON public.topup_refund_executions
    TO service_role;

COMMIT;
