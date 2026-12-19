BEGIN;

CREATE FUNCTION public.commercial_sale_environment()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        RETURN 'preproduction';
    END IF;

    IF public.commercial_production_capability_enabled(
        'supplier_submission'
    ) IS TRUE THEN
        RETURN 'production';
    END IF;

    RAISE EXCEPTION 'COMMERCIAL_SALES_NOT_ENABLED';
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_sale_environment()
FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.commercial_reserve_transaction(
    p_account_id uuid,
    p_request_id uuid,
    p_product_id uuid,
    p_recipient_phone text,
    p_expected_purchase_cents bigint,
    p_expected_selling_cents bigint
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_user_id uuid;
    v_transaction_id uuid;
    v_wallet_id uuid;
    v_ledger_id uuid;
    v_purchase_cents bigint;
    v_selling_cents bigint;
    v_product public.commercial_supplier_products%ROWTYPE;
    v_existing public.commercial_transactions%ROWTYPE;
BEGIN
    v_environment :=
        public.commercial_sale_environment();

    v_user_id := auth.uid();

    IF v_user_id IS NULL
       OR public.commercial_has_access(
           p_account_id, true
       ) IS NOT TRUE
    THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED';
    END IF;

    IF p_account_id IS NULL
       OR p_request_id IS NULL
       OR p_product_id IS NULL
       OR p_recipient_phone IS NULL
       OR p_recipient_phone !~ '^\+509[0-9]{8}$'
       OR p_expected_purchase_cents IS NULL
       OR p_expected_selling_cents IS NULL
       OR p_expected_purchase_cents <= 0
       OR p_expected_selling_cents <
          p_expected_purchase_cents
    THEN
        RAISE EXCEPTION 'INVALID_COMMERCIAL_TRANSACTION';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_sale:' || p_account_id::text,
            0
        )
    );

    IF public.commercial_has_access(
        p_account_id, true
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED';
    END IF;

    SELECT *
    INTO v_existing
    FROM public.commercial_transactions
    WHERE account_id = p_account_id
      AND request_id = p_request_id;

    IF FOUND THEN
        IF v_existing.supplier_environment
              IS DISTINCT FROM v_environment
           OR v_existing.created_by
              IS DISTINCT FROM v_user_id
           OR v_existing.product_id
              IS DISTINCT FROM p_product_id
           OR v_existing.recipient_phone
              IS DISTINCT FROM p_recipient_phone
           OR v_existing.purchase_cents
              IS DISTINCT FROM p_expected_purchase_cents
           OR v_existing.selling_cents
              IS DISTINCT FROM p_expected_selling_cents
        THEN
            RAISE EXCEPTION
                'TRANSACTION_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_existing.id;
    END IF;

    PERFORM public.commercial_assert_spending_allowed(
        p_account_id
    );

    SELECT *
    INTO v_product
    FROM public.commercial_supplier_products
    WHERE id = p_product_id
      AND supplier = 'dtone'
      AND supplier_environment = v_environment
      AND (
          v_environment = 'preproduction'
          OR (
              verified_at IS NOT NULL
              AND verification_reference IS NOT NULL
          )
      )
      AND country_code = 'HTI'
      AND active = true
    FOR SHARE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'SUPPLIER_PRODUCT_UNAVAILABLE';
    END IF;

    -- Keep catalog economics and both pricing
    -- calculations within a consistent pricing snapshot.

    SELECT
        (
            public.commercial_calculate_wholesale_price(
                p_product_id,
                v_environment
            ) * 100
        )::bigint,
        (
            public.commercial_calculate_account_price(
                p_account_id,
                p_product_id,
                v_environment,
                'customer_sale'
            ) * 100
        )::bigint
    INTO
        v_purchase_cents,
        v_selling_cents;

    IF v_purchase_cents
          IS DISTINCT FROM p_expected_purchase_cents
       OR v_selling_cents
          IS DISTINCT FROM p_expected_selling_cents
    THEN
        RAISE EXCEPTION 'COMMERCIAL_PRICE_CHANGED';
    END IF;

    SELECT id
    INTO v_wallet_id
    FROM public.commercial_wallets
    WHERE account_id = p_account_id
      AND wallet_type = 'business'
      AND currency = 'USD';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
    END IF;

    v_transaction_id := gen_random_uuid();

    v_ledger_id :=
        public.commercial_apply_wallet_movement(
            v_wallet_id,
            v_transaction_id,
            'reserve',
            -v_purchase_cents,
            v_purchase_cents,
            0,
            'commercial_transaction',
            v_transaction_id::text,
            v_user_id
        );

    INSERT INTO public.commercial_transactions (
        id,
        account_id,
        wallet_id,
        created_by,
        request_id,
        product_id,
        supplier,
        supplier_environment,
        supplier_product_id,
        product_name,
        carrier,
        product_type,
        recipient_phone,
        recipient_benefits,
        currency,
        supplier_cost_cents,
        supplier_fee_cents,
        purchase_cents,
        selling_cents,
        reservation_ledger_id
    )
    VALUES (
        v_transaction_id,
        p_account_id,
        v_wallet_id,
        v_user_id,
        p_request_id,
        v_product.id,
        v_product.supplier,
        v_product.supplier_environment,
        v_product.supplier_product_id,
        v_product.product_name,
        v_product.carrier,
        v_product.product_type,
        p_recipient_phone,
        v_product.recipient_benefits,
        'USD',
        (v_product.supplier_cost_usd * 100)::bigint,
        (v_product.supplier_fee_usd * 100)::bigint,
        v_purchase_cents,
        v_selling_cents,
        v_ledger_id
    );

    RETURN v_transaction_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_reserve_transaction(
        uuid, uuid, uuid, text, bigint, bigint
    )
FROM PUBLIC, anon, authenticated, service_role;

-- Keep execution private until settlement
-- and supplier submission are implemented.

CREATE OR REPLACE FUNCTION public.commercial_claim_transaction(
    p_transaction_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_environment text;
    v_account_id uuid;
    v_claimed_id uuid;
BEGIN
    v_environment :=
        public.commercial_sale_environment();

    IF p_transaction_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_TRANSACTION_ID';
    END IF;

    SELECT account_id
    INTO v_account_id
    FROM public.commercial_transactions
    WHERE id = p_transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_TRANSACTION_NOT_FOUND';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_sale:' || v_account_id::text,
            0
        )
    );

    PERFORM public.commercial_assert_spending_allowed(
        v_account_id
    );

    UPDATE public.commercial_transactions
    SET status = 'processing'
    WHERE id = p_transaction_id
      AND status = 'reserved'
      AND supplier = 'dtone'
      AND supplier_environment = v_environment
      AND supplier_transaction_id IS NULL
      AND settlement_ledger_id IS NULL
    RETURNING id INTO v_claimed_id;

    RETURN v_claimed_id IS NOT NULL;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_claim_transaction(uuid)
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION
    public.commercial_claim_transaction(uuid)
IS 'Private environment-authorized atomic first-submission claim. Never authorizes a second supplier submission.';

CREATE OR REPLACE FUNCTION public.commercial_prepare_sale(
    p_user_id uuid,
    p_account_id uuid,
    p_request_id uuid,
    p_product_id uuid,
    p_recipient_phone text,
    p_expected_purchase_cents bigint,
    p_expected_selling_cents bigint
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
    PERFORM public.commercial_sale_environment();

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

REVOKE ALL ON FUNCTION
    public.commercial_prepare_sale(
        uuid, uuid, uuid, uuid, text, bigint, bigint
    )
FROM PUBLIC, anon, authenticated, service_role;



COMMENT ON FUNCTION
    public.commercial_prepare_sale(
        uuid, uuid, uuid, uuid, text, bigint, bigint
    )
IS 'Trusted environment-authorized reservation and first-submission claim. Caller must independently authenticate p_user_id.';

CREATE OR REPLACE FUNCTION public.commercial_prepare_sale(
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
    PERFORM public.commercial_sale_environment();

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
IS 'Trusted environment-authorized sale preparation requiring recipient confirmation and authoritative carrier matching. Carrier mismatch rolls back reservation and claim.';

COMMIT;
