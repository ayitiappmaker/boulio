BEGIN;

CREATE TABLE public.commercial_wholesale_pricing_rules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    supplier_environment text NOT NULL
        CHECK (supplier_environment IN (
            'preproduction', 'production'
        )),

    supplier_product_id uuid
        REFERENCES public.commercial_supplier_products(id)
        ON DELETE RESTRICT,

    pricing_method text NOT NULL
        CHECK (pricing_method IN (
            'percentage_markup',
            'fixed_markup',
            'fixed_price'
        )),

    pricing_value numeric(12,4) NOT NULL
        CHECK (pricing_value >= 0),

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

CREATE UNIQUE INDEX commercial_wholesale_default_rule_idx
    ON public.commercial_wholesale_pricing_rules (
        supplier_environment
    )
    WHERE supplier_product_id IS NULL AND active;

CREATE UNIQUE INDEX commercial_wholesale_product_rule_idx
    ON public.commercial_wholesale_pricing_rules (
        supplier_environment,
        supplier_product_id
    )
    WHERE supplier_product_id IS NOT NULL AND active;

ALTER TABLE public.commercial_wholesale_pricing_rules
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_wholesale_pricing_rules
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE
    public.commercial_wholesale_pricing_rules
    TO service_role;

COMMENT ON TABLE public.commercial_wholesale_pricing_rules IS
    'Private Boulio wholesale pricing rules. Product-specific active rules override environment default rules.';

COMMIT;
