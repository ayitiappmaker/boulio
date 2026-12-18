BEGIN;

CREATE TABLE public.commercial_account_pricing_rules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id)
        ON DELETE RESTRICT,

    supplier_environment text NOT NULL
        CHECK (supplier_environment IN (
            'preproduction', 'production'
        )),

    supplier_product_id uuid
        REFERENCES public.commercial_supplier_products(id)
        ON DELETE RESTRICT,

    pricing_scope text NOT NULL
        CHECK (pricing_scope IN (
            'customer_sale',
            'agent_purchase',
            'agent_customer_sale'
        )),

    pricing_method text NOT NULL
        CHECK (pricing_method IN (
            'percentage_markup',
            'fixed_markup',
            'fixed_price'
        )),

    pricing_value numeric(12,4) NOT NULL
        CHECK (
            pricing_value >= 0
            AND pricing_value::text NOT IN (
                'NaN', 'Infinity', '-Infinity'
            )
        ),

    active boolean NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    CHECK (
        pricing_method <> 'fixed_price'
        OR (
            supplier_product_id IS NOT NULL
            AND pricing_value > 0
        )
    )
);

CREATE UNIQUE INDEX commercial_account_default_pricing_idx
    ON public.commercial_account_pricing_rules (
        account_id,
        supplier_environment,
        pricing_scope
    )
    WHERE supplier_product_id IS NULL AND active;

CREATE UNIQUE INDEX commercial_account_product_pricing_idx
    ON public.commercial_account_pricing_rules (
        account_id,
        supplier_environment,
        pricing_scope,
        supplier_product_id
    )
    WHERE supplier_product_id IS NOT NULL AND active;

CREATE TABLE public.commercial_operator_pricing_settings (
    account_id uuid PRIMARY KEY
        REFERENCES public.commercial_accounts(id)
        ON DELETE RESTRICT,

    show_operator_profit_to_agents boolean
        NOT NULL DEFAULT false,

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.commercial_account_pricing_rules
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.commercial_operator_pricing_settings
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_account_pricing_rules,
    public.commercial_operator_pricing_settings
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE
    public.commercial_account_pricing_rules,
    public.commercial_operator_pricing_settings
    TO service_role;

COMMIT;
