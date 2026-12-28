BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_reserve_transaction_internal(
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
    v_agent_id uuid;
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
           p_account_id, false
       ) IS NOT TRUE
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    IF p_account_id IS NULL
       OR p_request_id IS NULL
       OR p_product_id IS NULL
       OR p_recipient_phone IS NULL
       OR p_recipient_phone !~ '^\+509[0-9]{8}$'
       OR (
           p_expected_purchase_cents IS NULL
           AND public.commercial_has_access(
               p_account_id, true
           ) IS TRUE
       )
       OR p_expected_selling_cents IS NULL
       OR p_expected_selling_cents <= 0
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

    -- Serialize seller eligibility with agent lifecycle changes.
    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, false
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    IF p_expected_purchase_cents IS NULL
       AND public.commercial_has_access(
           p_account_id, true
       ) IS TRUE
    THEN
        RAISE EXCEPTION 'INVALID_COMMERCIAL_TRANSACTION';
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
           OR (
              p_expected_purchase_cents IS NOT NULL
              AND v_existing.purchase_cents
                  IS DISTINCT FROM p_expected_purchase_cents
           )
           OR v_existing.selling_cents
              IS DISTINCT FROM p_expected_selling_cents
        THEN
            RAISE EXCEPTION
                'TRANSACTION_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_existing.id;
    END IF;

    -- Require purchase confirmation for new sales when
    -- the seller is authorized to see financial pricing.
    -- Existing transaction retries are handled above.
    IF p_expected_purchase_cents IS NULL
       AND (
           public.commercial_has_access(
               p_account_id, true
           ) IS TRUE
           OR EXISTS (
               SELECT 1
               FROM public.commercial_operator_pricing_settings
               WHERE account_id = p_account_id
                 AND show_operator_profit_to_agents IS TRUE
           )
       )
    THEN
        RAISE EXCEPTION 'INVALID_COMMERCIAL_TRANSACTION';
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

    IF (
          p_expected_purchase_cents IS NOT NULL
          AND v_purchase_cents
              IS DISTINCT FROM p_expected_purchase_cents
       )
       OR v_selling_cents
          IS DISTINCT FROM p_expected_selling_cents
    THEN
        RAISE EXCEPTION 'COMMERCIAL_PRICE_CHANGED';
    END IF;

    IF public.commercial_has_access(
        p_account_id, true
    ) IS TRUE THEN

        SELECT id
        INTO v_wallet_id
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND wallet_type = 'business'
          AND currency = 'USD';

    ELSE

        SELECT a.id
        INTO STRICT v_agent_id
        FROM public.commercial_agents a
        JOIN public.commercial_memberships m
          ON m.id = a.membership_id
         AND m.account_id = a.operator_account_id
        WHERE a.operator_account_id = p_account_id
          AND m.user_id = v_user_id
          AND m.role = 'agent'
          AND m.status = 'active'
          AND a.status = 'active';

        SELECT id
        INTO v_wallet_id
        FROM public.commercial_wallets
        WHERE account_id = p_account_id
          AND agent_id = v_agent_id
          AND wallet_type = 'agent'
          AND currency = 'USD';

    END IF;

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

CREATE OR REPLACE FUNCTION public.commercial_reserve_transaction_internal(
    p_account_id uuid,
    p_request_id uuid,
    p_product_id uuid,
    p_recipient_phone text,
    p_expected_purchase_cents bigint,
    p_expected_selling_cents bigint,
    p_admin_user_id uuid,
    p_original_transaction_id uuid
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
    v_original public.commercial_transactions%ROWTYPE;
    v_release public.commercial_credit_ledger%ROWTYPE;
BEGIN
    v_environment :=
        public.commercial_sale_environment();

    IF p_admin_user_id IS NULL
       OR p_original_transaction_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_ADMIN_CONTEXT';
    END IF;

    v_user_id := p_admin_user_id;

    IF NOT EXISTS (
        SELECT 1 FROM auth.users
        WHERE id = v_user_id
    ) THEN
        RAISE EXCEPTION 'INVALID_ADMIN_ACTOR';
    END IF;

    IF p_account_id IS NULL
       OR p_request_id IS NULL
       OR p_product_id IS NULL
       OR p_recipient_phone IS NULL
       OR p_recipient_phone !~ '^\+509[0-9]{8}$'
       OR (
           p_expected_purchase_cents IS NULL
           AND public.commercial_has_access(
               p_account_id, true
           ) IS TRUE
       )
       OR p_expected_selling_cents IS NULL
       OR p_expected_selling_cents <= 0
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

    -- Serialize seller eligibility with agent lifecycle changes.
    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    SELECT *
    INTO v_original
    FROM public.commercial_transactions
    WHERE id = p_original_transaction_id
      AND account_id = p_account_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_original.status <> 'failed'
       OR v_original.failure_code
           IS DISTINCT FROM 'SUPPLIER_REJECTED'
       OR v_original.supplier_transaction_id IS NULL
       OR v_original.supplier_environment
           IS DISTINCT FROM v_environment
       OR v_original.product_id
           IS DISTINCT FROM p_product_id
       OR v_original.recipient_phone
           IS DISTINCT FROM p_recipient_phone
       OR v_original.purchase_cents
           IS DISTINCT FROM p_expected_purchase_cents
       OR v_original.selling_cents
           IS DISTINCT FROM p_expected_selling_cents
    THEN
        RAISE EXCEPTION 'REPROCESSING_NOT_ELIGIBLE';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.commercial_transaction_reprocessings
        WHERE original_transaction_id =
            p_original_transaction_id
    ) THEN
        RAISE EXCEPTION 'REPLACEMENT_ALREADY_EXISTS';
    END IF;

    SELECT *
    INTO v_release
    FROM public.commercial_credit_ledger
    WHERE id = v_original.settlement_ledger_id;

    IF NOT FOUND
       OR v_release.wallet_id
           IS DISTINCT FROM v_original.wallet_id
       OR v_release.entry_type <> 'release'
       OR v_release.reference_type <> 'commercial_transaction'
       OR v_release.reference_id
           IS DISTINCT FROM v_original.id::text
       OR v_release.reserved_delta_cents
           <> -v_original.purchase_cents
       OR v_release.available_delta_cents < 0
       OR v_release.deficit_delta_cents > 0
       OR v_release.available_delta_cents
           - v_release.deficit_delta_cents
           <> v_original.purchase_cents
    THEN
        RAISE EXCEPTION 'INVALID_ORIGINAL_RELEASE';
    END IF;

    IF p_expected_purchase_cents IS NULL
       AND public.commercial_has_access(
           p_account_id, true
       ) IS TRUE
    THEN
        RAISE EXCEPTION 'INVALID_COMMERCIAL_TRANSACTION';
    END IF;

    SELECT *
    INTO v_existing
    FROM public.commercial_transactions
    WHERE account_id = p_account_id
      AND request_id = p_request_id;

    IF FOUND THEN
        RAISE EXCEPTION 'TRANSACTION_IDEMPOTENCY_CONFLICT';
    END IF;

    -- Require purchase confirmation for new sales when
    -- the seller is authorized to see financial pricing.
    -- Existing transaction retries are handled above.
    IF p_expected_purchase_cents IS NULL
       AND (
           public.commercial_has_access(
               p_account_id, true
           ) IS TRUE
           OR EXISTS (
               SELECT 1
               FROM public.commercial_operator_pricing_settings
               WHERE account_id = p_account_id
                 AND show_operator_profit_to_agents IS TRUE
           )
       )
    THEN
        RAISE EXCEPTION 'INVALID_COMMERCIAL_TRANSACTION';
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

    IF v_product.carrier
           IS DISTINCT FROM v_original.carrier
       OR v_product.supplier_product_id
           IS DISTINCT FROM v_original.supplier_product_id
       OR v_product.product_type
           IS DISTINCT FROM v_original.product_type
       OR v_product.recipient_benefits
           IS DISTINCT FROM v_original.recipient_benefits
    THEN
        RAISE EXCEPTION 'REPROCESSING_PRODUCT_CHANGED';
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

    IF (
          p_expected_purchase_cents IS NOT NULL
          AND v_purchase_cents
              IS DISTINCT FROM p_expected_purchase_cents
       )
       OR v_selling_cents
          IS DISTINCT FROM p_expected_selling_cents
    THEN
        RAISE EXCEPTION 'COMMERCIAL_PRICE_CHANGED';
    END IF;

    SELECT id
    INTO v_wallet_id
    FROM public.commercial_wallets
    WHERE id = v_original.wallet_id
      AND account_id = p_account_id
      AND currency = 'USD';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
    END IF;

    IF v_wallet_id IS DISTINCT FROM v_original.wallet_id
    THEN
        RAISE EXCEPTION 'REPROCESSING_WALLET_CHANGED';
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

COMMIT;
