BEGIN;

CREATE TABLE public.commercial_funding_policy (
    currency text PRIMARY KEY
        CHECK (currency = 'USD'),

    minimum_cents bigint NOT NULL
        CHECK (minimum_cents > 0),

    maximum_cents bigint NOT NULL,

    fee_enabled boolean NOT NULL DEFAULT false,

    fee_basis_points integer NOT NULL DEFAULT 0
        CHECK (fee_basis_points BETWEEN 0 AND 300),

    fee_fixed_cents bigint NOT NULL DEFAULT 0
        CHECK (fee_fixed_cents >= 0),

    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT commercial_funding_limits_check
        CHECK (maximum_cents >= minimum_cents),

    -- Enabling fees requires a subsequent compliance-
    -- reviewed implementation.

    CONSTRAINT commercial_funding_fee_disabled
        CHECK (fee_enabled = false)
);

INSERT INTO public.commercial_funding_policy (
    currency,
    minimum_cents,
    maximum_cents
)
VALUES (
    'USD',
    2500,
    50000
);


CREATE TABLE public.commercial_credit_fundings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id)
        ON DELETE RESTRICT,

    created_by uuid NOT NULL
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    request_id uuid NOT NULL,

    currency text NOT NULL DEFAULT 'USD'
        CHECK (currency = 'USD'),

    credit_cents bigint NOT NULL
        CHECK (credit_cents > 0),

    fee_cents bigint NOT NULL DEFAULT 0
        CHECK (fee_cents >= 0),

    total_cents bigint NOT NULL
        CHECK (total_cents > 0),

    stripe_environment text NOT NULL
        CHECK (stripe_environment IN ('test', 'live')),

    stripe_payment_intent_id text,

    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN (
            'pending',
            'credited',
            'canceled'
        )),

    credited_ledger_id uuid UNIQUE
        REFERENCES public.commercial_credit_ledger(id)
        ON DELETE RESTRICT,

    credited_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT commercial_funding_total_check
        CHECK (
            total_cents = credit_cents + fee_cents
        ),

    CONSTRAINT commercial_funding_fee_initially_zero
        CHECK (fee_cents = 0),

    CONSTRAINT commercial_funding_request_unique
        UNIQUE (account_id, request_id),

    CONSTRAINT commercial_funding_credit_state_check
        CHECK (
            (
                status = 'credited'
                AND credited_at IS NOT NULL
                AND credited_ledger_id IS NOT NULL
                AND stripe_payment_intent_id IS NOT NULL
            )
            OR
            (
                status <> 'credited'
                AND credited_at IS NULL
                AND credited_ledger_id IS NULL
            )
        )
);

CREATE UNIQUE INDEX commercial_funding_payment_unique
    ON public.commercial_credit_fundings (
        stripe_environment,
        stripe_payment_intent_id
    )
    WHERE stripe_payment_intent_id IS NOT NULL;

CREATE INDEX commercial_funding_account_history_idx
    ON public.commercial_credit_fundings (
        account_id,
        created_at DESC
    );


ALTER TABLE public.commercial_funding_policy
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.commercial_credit_fundings
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_funding_policy,
    public.commercial_credit_fundings
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
    public.commercial_funding_policy,
    public.commercial_credit_fundings
TO service_role;

COMMIT;
