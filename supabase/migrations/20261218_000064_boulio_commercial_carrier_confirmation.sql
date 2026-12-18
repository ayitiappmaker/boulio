BEGIN;

CREATE FUNCTION public.commercial_prepare_sale(
    p_user_id uuid,
    p_account_id uuid,
    p_request_id uuid,
    p_product_id uuid,
    p_recipient_phone text,
    p_expected_purchase_cents bigint,
    p_expected_selling_cents bigint,
    p_confirmed_carrier text,
    p_recipient_confirmed boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_result jsonb;
BEGIN
    IF pg_catalog.current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'COMMERCIAL_SALES_NOT_ENABLED';
    END IF;

    IF p_recipient_confirmed IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'RECIPIENT_CONFIRMATION_REQUIRED';
    END IF;

    IF p_confirmed_carrier IS NULL
       OR p_confirmed_carrier NOT IN ('Digicel', 'Natcom')
    THEN
        RAISE EXCEPTION 'CARRIER_CONFIRMATION_REQUIRED';
    END IF;

    v_result := public.commercial_prepare_sale(
        p_user_id,
        p_account_id,
        p_request_id,
        p_product_id,
        p_recipient_phone,
        p_expected_purchase_cents,
        p_expected_selling_cents
    );

    IF v_result->>'carrier'
       IS DISTINCT FROM p_confirmed_carrier
    THEN
        RAISE EXCEPTION 'COMMERCIAL_CARRIER_MISMATCH';
    END IF;

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_prepare_sale(
        uuid, uuid, uuid, uuid, text, bigint, bigint
    )
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION
    public.commercial_prepare_sale(
        uuid, uuid, uuid, uuid, text, bigint, bigint,
        text, boolean
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_prepare_sale(
        uuid, uuid, uuid, uuid, text, bigint, bigint,
        text, boolean
    )
TO service_role;

COMMENT ON FUNCTION
    public.commercial_prepare_sale(
        uuid, uuid, uuid, uuid, text, bigint, bigint,
        text, boolean
    )
IS 'Trusted sandbox-only sale preparation requiring recipient confirmation and authoritative carrier matching. Carrier mismatch rolls back reservation and claim.';

COMMIT;
