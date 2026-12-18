BEGIN;

GRANT EXECUTE ON FUNCTION
    public.commercial_record_supplier_outcome(
        uuid, uuid, text, text
    )
TO service_role;

COMMIT;
