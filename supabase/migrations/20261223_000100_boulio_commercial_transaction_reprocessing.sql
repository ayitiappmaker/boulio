BEGIN;

CREATE TABLE public.commercial_transaction_reprocessings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    original_transaction_id uuid NOT NULL UNIQUE
        REFERENCES public.commercial_transactions(id),

    replacement_transaction_id uuid NOT NULL UNIQUE
        REFERENCES public.commercial_transactions(id),

    administrator_id uuid NOT NULL
        REFERENCES auth.users(id),

    reason text NOT NULL
        CHECK (
            char_length(btrim(reason))
            BETWEEN 5 AND 1000
        ),

    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT commercial_reprocessing_distinct_transactions
        CHECK (
            original_transaction_id <>
            replacement_transaction_id
        )
);

ALTER TABLE public.commercial_transaction_reprocessings
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_transaction_reprocessings
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
    public.commercial_transaction_reprocessings
TO service_role;

COMMENT ON TABLE
    public.commercial_transaction_reprocessings
IS 'Administrator-authorized replacement transaction audit.
Original financial records remain unchanged.
Each original transaction permits one direct replacement.';

COMMIT;
