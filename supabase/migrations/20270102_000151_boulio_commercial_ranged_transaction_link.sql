BEGIN;

ALTER TABLE public.commercial_transactions
    ADD COLUMN ranged_authorization_id uuid
        REFERENCES public.commercial_ranged_authorizations(id);

ALTER TABLE public.commercial_transactions
    ALTER COLUMN product_id DROP NOT NULL;

ALTER TABLE public.commercial_transactions
    ADD CONSTRAINT commercial_transaction_product_source_check
        CHECK (
            num_nonnulls(
                product_id,
                ranged_authorization_id
            ) = 1
        );

ALTER TABLE public.commercial_transactions
    ADD CONSTRAINT commercial_ranged_authorization_unique
        UNIQUE (ranged_authorization_id);

CREATE FUNCTION public.commercial_protect_ranged_transaction_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.ranged_authorization_id
        IS DISTINCT FROM OLD.ranged_authorization_id
    THEN
        RAISE EXCEPTION
            'COMMERCIAL_RANGED_AUTHORIZATION_IMMUTABLE';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER commercial_ranged_transaction_link_protection
BEFORE UPDATE ON public.commercial_transactions
FOR EACH ROW
EXECUTE FUNCTION
    public.commercial_protect_ranged_transaction_link();

REVOKE ALL ON FUNCTION
    public.commercial_protect_ranged_transaction_link()
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON COLUMN
    public.commercial_transactions.ranged_authorization_id
IS 'Unique immutable reference to an authorized ranged airtime purchase.';

COMMIT;
