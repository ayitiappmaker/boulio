BEGIN;

CREATE TABLE public.commercial_supplier_products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    supplier text NOT NULL
        CHECK (supplier = 'dtone'),

    supplier_environment text NOT NULL
        CHECK (supplier_environment IN (
            'preproduction', 'production'
        )),

    supplier_product_id text NOT NULL,

    country_code text NOT NULL
        CHECK (country_code = 'HTI'),

    carrier text NOT NULL
        CHECK (carrier IN ('Digicel', 'Natcom')),

    product_type text NOT NULL
        CHECK (product_type IN ('airtime', 'data')),

    product_name text NOT NULL,

    supplier_cost_usd numeric(12,2) NOT NULL
        CHECK (supplier_cost_usd > 0),

    supplier_fee_usd numeric(12,2) NOT NULL
        CHECK (supplier_fee_usd >= 0),

    supplier_retail_usd numeric(12,2)
        CHECK (supplier_retail_usd > 0),

    recipient_benefits jsonb NOT NULL
        CHECK (jsonb_typeof(recipient_benefits) = 'array')
        CHECK (jsonb_array_length(recipient_benefits) > 0),

    active boolean NOT NULL DEFAULT false,

    source_fetched_at timestamptz NOT NULL,

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (
        supplier,
        supplier_environment,
        supplier_product_id
    )
);

ALTER TABLE public.commercial_supplier_products
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commercial_supplier_products
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.commercial_supplier_products
    TO service_role;

CREATE INDEX commercial_supplier_products_catalog_idx
    ON public.commercial_supplier_products (
        supplier_environment,
        country_code,
        carrier,
        product_type
    )
    WHERE active = true;

COMMENT ON TABLE public.commercial_supplier_products IS
    'Restricted fixed-value supplier catalog. Never expose supplier economics directly to commercial clients.';

COMMIT;
