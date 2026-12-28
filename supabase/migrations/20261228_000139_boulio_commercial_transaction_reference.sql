BEGIN;

CREATE SEQUENCE public.commercial_transaction_reference_seq
    AS bigint
    START WITH 100000000000
    MAXVALUE 999999999999
    NO CYCLE;

ALTER TABLE public.commercial_transactions
    ADD COLUMN transaction_reference bigint NOT NULL
        DEFAULT nextval('public.commercial_transaction_reference_seq');

ALTER TABLE public.commercial_transactions
    ADD CONSTRAINT commercial_transaction_reference_unique
        UNIQUE (transaction_reference),
    ADD CONSTRAINT commercial_transaction_reference_length
        CHECK (
            transaction_reference BETWEEN
                100000000000 AND 999999999999
        );

CREATE FUNCTION public.commercial_guard_transaction_reference()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.transaction_reference IS DISTINCT FROM
        OLD.transaction_reference
    THEN
        RAISE EXCEPTION 'COMMERCIAL_TRANSACTION_REFERENCE_IMMUTABLE';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER commercial_transaction_reference_guard
BEFORE UPDATE ON public.commercial_transactions
FOR EACH ROW
EXECUTE FUNCTION public.commercial_guard_transaction_reference();

ALTER SEQUENCE public.commercial_transaction_reference_seq
    OWNED BY public.commercial_transactions.transaction_reference;

REVOKE ALL ON SEQUENCE
    public.commercial_transaction_reference_seq
FROM PUBLIC, anon, authenticated;

COMMIT;
