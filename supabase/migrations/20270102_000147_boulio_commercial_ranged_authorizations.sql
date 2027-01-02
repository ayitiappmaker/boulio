BEGIN;

CREATE TABLE public.commercial_ranged_authorizations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id),

    created_by uuid NOT NULL
        REFERENCES auth.users(id),

    agent_id uuid
        REFERENCES public.commercial_agents(id),

    request_id uuid NOT NULL,

    ranged_product_id uuid NOT NULL
        REFERENCES public.commercial_supplier_ranged_products(id),

    supplier_environment text NOT NULL
        CHECK (supplier_environment IN (
            'production', 'preproduction'
        )),

    supplier_external_reference uuid NOT NULL
        DEFAULT gen_random_uuid(),

    supplier_transaction_id text
        CHECK (
            supplier_transaction_id IS NULL
            OR supplier_transaction_id ~ '^[1-9][0-9]{0,18}$'
        ),

    recipient_phone text NOT NULL
        CHECK (recipient_phone ~ '^\+509[0-9]{8}$'),

    source_amount_cents bigint NOT NULL
        CHECK (
            source_amount_cents > 0
            AND source_amount_cents <= 9007199254740991
        ),

    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN (
            'pending',
            'authorizing',
            'authorization_unknown',
            'authorized',
            'cancelling',
            'cancellation_unknown',
            'cancelled',
            'rejected'
        )),

    adjusted_source_usd numeric,

    recipient_htg numeric,

    supplier_cost_cents bigint,

    supplier_fee_cents bigint,

    boulio_wholesale_cents bigint,

    purchase_cents bigint,

    selling_cents bigint,

    expires_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (account_id, request_id),

    UNIQUE (supplier_external_reference),

    UNIQUE (
        supplier_environment,
        supplier_transaction_id
    ),

    CONSTRAINT commercial_ranged_price_snapshot_check
    CHECK (
        num_nonnulls(
            adjusted_source_usd,
            recipient_htg,
            supplier_cost_cents,
            supplier_fee_cents,
            boulio_wholesale_cents,
            purchase_cents,
            selling_cents
        ) = 0
        OR (
            num_nonnulls(
                adjusted_source_usd,
                recipient_htg,
                supplier_cost_cents,
                supplier_fee_cents,
                boulio_wholesale_cents,
                purchase_cents,
                selling_cents
            ) = 7
            AND adjusted_source_usd > 0
            AND adjusted_source_usd::text NOT IN (
                'NaN', 'Infinity', '-Infinity'
            )
            AND recipient_htg > 0
            AND recipient_htg::text NOT IN (
                'NaN', 'Infinity', '-Infinity'
            )
            AND supplier_cost_cents > 0
            AND supplier_fee_cents >= 0
            AND boulio_wholesale_cents >=
                supplier_cost_cents::numeric
                + supplier_fee_cents::numeric
            AND purchase_cents >= boulio_wholesale_cents
            AND selling_cents >= purchase_cents
            AND selling_cents <= 9007199254740991
            AND supplier_transaction_id IS NOT NULL
            AND expires_at IS NOT NULL
        )
    ),

    CONSTRAINT commercial_ranged_authorized_snapshot_check
    CHECK (
        status <> 'authorized'
        OR selling_cents IS NOT NULL
    )
);

CREATE INDEX commercial_ranged_authorization_recovery_idx
ON public.commercial_ranged_authorizations (
    status,
    updated_at
)
WHERE status IN (
    'pending',
    'authorizing',
    'authorization_unknown',
    'authorized',
    'cancelling',
    'cancellation_unknown'
);

ALTER TABLE public.commercial_ranged_authorizations
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_ranged_authorizations
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
    public.commercial_ranged_authorizations
TO service_role;

COMMENT ON TABLE public.commercial_ranged_authorizations
IS 'Restricted supplier authorization records before wallet
reservation. Writes must use controlled database functions.';

COMMIT;
