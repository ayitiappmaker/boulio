BEGIN;

GRANT EXECUTE ON FUNCTION public.commercial_sale_environment() TO service_role;

CREATE OR REPLACE FUNCTION public.commercial_prepare_sale(
    p_user_id uuid,
    p_account_id uuid,
    p_request_id uuid,
    p_product_id uuid,
    p_recipient_phone text,
    p_expected_purchase_cents bigint,
    p_expected_selling_cents bigint,
    p_expected_environment text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_transaction_id uuid;
    v_transaction public.commercial_transactions%ROWTYPE;
    v_claimed boolean := false;
    v_previous_sub text;
    v_previous_claims text;
BEGIN
    IF p_expected_environment IS DISTINCT FROM
       public.commercial_sale_environment() THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_MISMATCH';
    END IF;

    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    v_previous_sub := pg_catalog.current_setting(
        'request.jwt.claim.sub', true
    );

    v_previous_claims := pg_catalog.current_setting(
        'request.jwt.claims', true
    );

    PERFORM pg_catalog.set_config(
        'request.jwt.claim.sub',
        p_user_id::text,
        true
    );

    PERFORM pg_catalog.set_config(
        'request.jwt.claims',
        pg_catalog.jsonb_build_object(
            'sub', p_user_id::text,
            'role', 'authenticated'
        )::text,
        true
    );

    IF auth.uid() IS DISTINCT FROM p_user_id
       OR NOT public.commercial_has_access(
           p_account_id, true
       )
    THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED';
    END IF;

    v_transaction_id :=
        public.commercial_reserve_transaction(
            p_account_id,
            p_request_id,
            p_product_id,
            p_recipient_phone,
            p_expected_purchase_cents,
            p_expected_selling_cents
        );

    SELECT *
    INTO STRICT v_transaction
    FROM public.commercial_transactions
    WHERE id = v_transaction_id;

    IF v_transaction.status = 'reserved' THEN
        v_claimed :=
            public.commercial_claim_transaction(
                v_transaction_id
            );
    END IF;

    SELECT *
    INTO STRICT v_transaction
    FROM public.commercial_transactions
    WHERE id = v_transaction_id;

    PERFORM pg_catalog.set_config(
        'request.jwt.claim.sub',
        COALESCE(v_previous_sub, ''),
        true
    );

    PERFORM pg_catalog.set_config(
        'request.jwt.claims',
        COALESCE(v_previous_claims, ''),
        true
    );

    RETURN pg_catalog.jsonb_build_object(
        'transaction_id', v_transaction.id,
        'status', v_transaction.status,
        'submission_authorized', v_claimed,
        'supplier_environment',
            v_transaction.supplier_environment,
        'supplier_product_id',
            v_transaction.supplier_product_id,
        'supplier_external_reference',
            v_transaction.supplier_external_reference,
        'recipient_phone',
            v_transaction.recipient_phone,
        'carrier', v_transaction.carrier,
        'purchase_cents',
            v_transaction.purchase_cents,
        'selling_cents',
            v_transaction.selling_cents
    );
END;
$function$;


CREATE OR REPLACE FUNCTION public.commercial_prepare_sale(
    p_user_id uuid,
    p_account_id uuid,
    p_request_id uuid,
    p_product_id uuid,
    p_recipient_phone text,
    p_expected_purchase_cents bigint,
    p_expected_selling_cents bigint,
    p_confirmed_carrier text,
    p_recipient_confirmed boolean,
    p_expected_environment text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_result jsonb;
BEGIN
    IF p_expected_environment IS DISTINCT FROM
       public.commercial_sale_environment() THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_MISMATCH';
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
        p_expected_selling_cents,
        p_expected_environment
    );

    IF v_result->>'carrier'
       IS DISTINCT FROM p_confirmed_carrier
    THEN
        RAISE EXCEPTION 'COMMERCIAL_CARRIER_MISMATCH';
    END IF;

    RETURN v_result;
END;
$function$;


REVOKE ALL ON FUNCTION public.commercial_prepare_sale(uuid, uuid, uuid, uuid, text, bigint, bigint, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.commercial_prepare_sale(uuid, uuid, uuid, uuid, text, bigint, bigint, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commercial_prepare_sale(uuid, uuid, uuid, uuid, text, bigint, bigint, text, boolean, text) TO service_role;
REVOKE ALL ON FUNCTION public.commercial_prepare_sale(uuid, uuid, uuid, uuid, text, bigint, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.commercial_prepare_sale(uuid, uuid, uuid, uuid, text, bigint, bigint, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
