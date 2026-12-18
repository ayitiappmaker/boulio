BEGIN;

CREATE TABLE public.commercial_funding_disputes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    funding_id uuid NOT NULL
        REFERENCES public.commercial_credit_fundings(id)
        ON DELETE RESTRICT,

    stripe_dispute_id text NOT NULL
        CHECK (stripe_dispute_id ~ '^dp_[A-Za-z0-9]+$'),

    stripe_payment_intent_id text NOT NULL,

    stripe_environment text NOT NULL
        CHECK (stripe_environment IN ('test', 'live')),

    amount_cents bigint NOT NULL
        CHECK (amount_cents > 0),

    currency text NOT NULL DEFAULT 'USD'
        CHECK (currency = 'USD'),

    status text NOT NULL
        CHECK (status IN (
            'open',
            'won',
            'lost'
        )),

    reconciliation_status text NOT NULL DEFAULT 'pending'
        CHECK (reconciliation_status IN (
            'pending',
            'reconciled'
        )),

    last_stripe_event_id text NOT NULL,

    last_stripe_event_created bigint NOT NULL
        CHECK (last_stripe_event_created > 0),

    reversal_ledger_id uuid UNIQUE
        REFERENCES public.commercial_credit_ledger(id)
        ON DELETE RESTRICT,

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (
        stripe_environment,
        stripe_dispute_id
    )
);

CREATE INDEX commercial_disputes_funding_idx
    ON public.commercial_funding_disputes(funding_id);

ALTER TABLE public.commercial_funding_disputes
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commercial_funding_disputes
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.commercial_funding_disputes
TO service_role;


CREATE FUNCTION public.commercial_assert_spending_allowed(
    p_account_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF p_account_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_COMMERCIAL_ACCOUNT';
    END IF;

    -- Serialize spending authorization and future dispute
    -- transitions against the same business account.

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

    -- Parent business deficits must also block agent sales.

    IF EXISTS (
        SELECT 1
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND wallet_type = 'business'
          AND deficit_cents > 0
    ) THEN
        RAISE EXCEPTION 'OUTSTANDING_BUSINESS_DEFICIT';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_assert_spending_allowed(uuid)
FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
