BEGIN;

CREATE TABLE public.commercial_transactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id),

    wallet_id uuid NOT NULL
        REFERENCES public.commercial_wallets(id),

    created_by uuid NOT NULL
        REFERENCES auth.users(id),

    request_id uuid NOT NULL,

    product_id uuid NOT NULL
        REFERENCES public.commercial_supplier_products(id),

    supplier text NOT NULL
        CHECK (supplier = 'dtone'),

    supplier_environment text NOT NULL
        CHECK (supplier_environment IN (
            'preproduction', 'production'
        )),

    supplier_product_id text NOT NULL,

    product_name text NOT NULL,

    carrier text NOT NULL
        CHECK (carrier IN ('Digicel', 'Natcom')),

    product_type text NOT NULL
        CHECK (product_type IN ('airtime', 'data')),

    recipient_phone text NOT NULL
        CHECK (recipient_phone ~ '^\+509[0-9]{8}$'),

    recipient_benefits jsonb NOT NULL
        CHECK (
            jsonb_typeof(recipient_benefits) = 'array'
        ),

    currency text NOT NULL DEFAULT 'USD'
        CHECK (currency = 'USD'),

    supplier_cost_cents bigint NOT NULL
        CHECK (supplier_cost_cents > 0),

    supplier_fee_cents bigint NOT NULL
        CHECK (supplier_fee_cents >= 0),

    purchase_cents bigint NOT NULL
        CHECK (purchase_cents > 0),

    selling_cents bigint NOT NULL
        CHECK (selling_cents > 0),

    boulio_margin_cents bigint
        GENERATED ALWAYS AS (
            purchase_cents
            - supplier_cost_cents
            - supplier_fee_cents
        ) STORED,

    business_margin_cents bigint
        GENERATED ALWAYS AS (
            selling_cents - purchase_cents
        ) STORED,

    status text NOT NULL DEFAULT 'reserved'
        CHECK (status IN (
            'reserved',
            'processing',
            'completed',
            'failed',
            'unresolved'
        )),

    supplier_external_reference uuid NOT NULL
        DEFAULT gen_random_uuid(),

    supplier_transaction_id text,

    reservation_ledger_id uuid NOT NULL
        REFERENCES public.commercial_credit_ledger(id),

    settlement_ledger_id uuid
        REFERENCES public.commercial_credit_ledger(id),

    failure_code text,

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    completed_at timestamptz,

    UNIQUE (account_id, request_id),

    UNIQUE (supplier_external_reference),

    UNIQUE (reservation_ledger_id),

    UNIQUE (settlement_ledger_id),

    CHECK (
        purchase_cents >=
        supplier_cost_cents + supplier_fee_cents
    ),

    CHECK (selling_cents >= purchase_cents),

    CHECK (
        (
            status IN ('completed', 'failed')
            AND settlement_ledger_id IS NOT NULL
        )
        OR
        (
            status IN (
                'reserved',
                'processing',
                'unresolved'
            )
            AND settlement_ledger_id IS NULL
        )
    ),

    CHECK (
        (status = 'completed' AND completed_at IS NOT NULL)
        OR
        (status <> 'completed' AND completed_at IS NULL)
    )
);

CREATE UNIQUE INDEX commercial_transactions_supplier_id_idx
ON public.commercial_transactions (
    supplier,
    supplier_environment,
    supplier_transaction_id
)
WHERE supplier_transaction_id IS NOT NULL;

CREATE INDEX commercial_transactions_account_history_idx
ON public.commercial_transactions (
    account_id,
    created_at DESC
);

CREATE INDEX commercial_transactions_unresolved_idx
ON public.commercial_transactions (
    status,
    created_at
)
WHERE status IN (
    'reserved',
    'processing',
    'unresolved'
);

ALTER TABLE public.commercial_transactions
ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commercial_transactions
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.commercial_transactions
TO service_role;

COMMENT ON TABLE public.commercial_transactions IS
'Commercial transaction records with server-calculated pricing
snapshots and wallet ledger references. Financial mutations
must occur through controlled database functions.';

COMMIT;
