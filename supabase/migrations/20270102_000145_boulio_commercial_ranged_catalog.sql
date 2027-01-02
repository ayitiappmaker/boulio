BEGIN;

CREATE TABLE public.commercial_supplier_ranged_products (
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

    product_name text NOT NULL
        CHECK (length(trim(product_name)) > 0),

    source_min_usd numeric NOT NULL
        CHECK (source_min_usd > 0),

    source_max_usd numeric NOT NULL
        CHECK (source_max_usd >= source_min_usd),

    wholesale_min_usd numeric(12,2) NOT NULL
        CHECK (wholesale_min_usd > 0),

    wholesale_max_usd numeric(12,2) NOT NULL
        CHECK (wholesale_max_usd >= wholesale_min_usd),

    retail_min_usd numeric(12,2) NOT NULL
        CHECK (retail_min_usd > 0),

    retail_max_usd numeric(12,2) NOT NULL
        CHECK (retail_max_usd >= retail_min_usd),

    supplier_fee_usd numeric(12,2) NOT NULL
        CHECK (supplier_fee_usd >= 0),

    recipient_benefits jsonb NOT NULL
        CHECK (
            CASE
                WHEN jsonb_typeof(recipient_benefits) = 'array'
                THEN jsonb_array_length(recipient_benefits) > 0
                ELSE false
            END
        ),

    active boolean NOT NULL DEFAULT false
        CHECK (active = false),

    source_fetched_at timestamptz NOT NULL,

    verified_at timestamptz NOT NULL,

    verification_reference text NOT NULL
        CHECK (length(trim(verification_reference)) > 0),

    created_at timestamptz NOT NULL DEFAULT now(),

    updated_at timestamptz NOT NULL DEFAULT now(),

    CHECK (
        (carrier = 'Digicel' AND supplier_product_id = '42439')
        OR
        (carrier = 'Natcom' AND supplier_product_id = '11213')
    ),

    UNIQUE (
        supplier,
        supplier_environment,
        supplier_product_id
    )
);

ALTER TABLE public.commercial_supplier_ranged_products
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_supplier_ranged_products
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE
    ON TABLE public.commercial_supplier_ranged_products
    TO service_role;

COMMENT ON TABLE
    public.commercial_supplier_ranged_products
IS 'Restricted ranged airtime catalog. Sales disabled until amount-aware pricing and fulfillment are implemented.';

COMMIT;
