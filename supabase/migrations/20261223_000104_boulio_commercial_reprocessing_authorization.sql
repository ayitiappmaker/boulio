BEGIN;

REVOKE ALL ON FUNCTION
public.commercial_prepare_reprocessing(
    uuid, uuid, uuid, text, text, uuid
)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
public.commercial_prepare_reprocessing(
    uuid, uuid, uuid, text, text, uuid
)
TO service_role;

COMMIT;
