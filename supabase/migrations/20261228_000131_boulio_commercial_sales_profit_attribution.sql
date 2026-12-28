BEGIN;

-- B2B.07: Historical wholesale snapshots and profit attribution.
-- NULL wholesale snapshots identify legacy transaction economics.

ALTER TABLE public.commercial_transactions
    ADD COLUMN boulio_wholesale_cents bigint;

ALTER TABLE public.commercial_transactions
    ADD CONSTRAINT commercial_transaction_wholesale_check
    CHECK (
        boulio_wholesale_cents IS NULL
        OR (
            boulio_wholesale_cents > 0
            AND boulio_wholesale_cents >=
                supplier_cost_cents + supplier_fee_cents
            AND purchase_cents >= boulio_wholesale_cents
        )
    );

ALTER TABLE public.commercial_transactions
    ADD COLUMN operator_margin_cents bigint
    GENERATED ALWAYS AS (
        CASE
            WHEN boulio_wholesale_cents IS NULL THEN NULL
            ELSE purchase_cents - boulio_wholesale_cents
        END
    ) STORED;


-- Preserve legacy Boulio margins while correcting new sales.

ALTER TABLE public.commercial_transactions
    DROP COLUMN boulio_margin_cents;

ALTER TABLE public.commercial_transactions
    ADD COLUMN boulio_margin_cents bigint
    GENERATED ALWAYS AS (
        COALESCE(boulio_wholesale_cents, purchase_cents)
        - supplier_cost_cents
        - supplier_fee_cents
    ) STORED;

-- Agent retail profit applies only to the new agent
-- accounting model. Direct business sales retain
-- their existing business margin.

ALTER TABLE public.commercial_transactions
    ADD COLUMN agent_margin_cents bigint
    GENERATED ALWAYS AS (
        CASE
            WHEN boulio_wholesale_cents IS NULL THEN NULL
            ELSE selling_cents - purchase_cents
        END
    ) STORED;


-- Dedicated operator profit settlement ledger entry.

ALTER TABLE public.commercial_credit_ledger
    DROP CONSTRAINT commercial_credit_ledger_entry_type_check;

ALTER TABLE public.commercial_credit_ledger
    ADD CONSTRAINT commercial_credit_ledger_entry_type_check
    CHECK (entry_type IN (
        'funding',
        'reserve',
        'capture',
        'release',
        'transfer_out',
        'transfer_in',
        'reversal',
        'adjustment',
        'profit_credit'
    ));

CREATE OR REPLACE FUNCTION public.commercial_apply_wallet_movement(
    p_wallet_id uuid,
    p_operation_id uuid,
    p_entry_type text,
    p_available_delta bigint,
    p_reserved_delta bigint,
    p_deficit_delta bigint,
    p_reference_type text,
    p_reference_id text,
    p_actor_user_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_wallet public.commercial_wallets%ROWTYPE;
    v_existing public.commercial_credit_ledger%ROWTYPE;
    v_entry_id uuid;
    v_available bigint;
    v_reserved bigint;
    v_deficit bigint;
    v_account_id uuid;
BEGIN
    IF p_wallet_id IS NULL
        OR p_operation_id IS NULL
        OR p_entry_type IS NULL
        OR p_available_delta IS NULL
        OR p_reserved_delta IS NULL
        OR p_deficit_delta IS NULL
        OR NULLIF(trim(p_reference_type), '') IS NULL
        OR NULLIF(trim(p_reference_id), '') IS NULL
    THEN
        RAISE EXCEPTION 'INVALID_FINANCIAL_OPERATION';
    END IF;

    -- Serialize financial movements for this wallet.

    IF p_entry_type = 'reserve' THEN
        SELECT account_id
        INTO v_account_id
        FROM public.commercial_wallets
        WHERE id = p_wallet_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
        END IF;

        PERFORM public.commercial_assert_spending_allowed(
            v_account_id
        );
    END IF;

    SELECT *
    INTO v_wallet
    FROM public.commercial_wallets
    WHERE id = p_wallet_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
    END IF;

    -- Idempotent replay must match the original operation.

    SELECT *
    INTO v_existing
    FROM public.commercial_credit_ledger
    WHERE wallet_id = p_wallet_id
      AND operation_id = p_operation_id;

    IF FOUND THEN
        IF v_existing.entry_type
                IS DISTINCT FROM p_entry_type
            OR v_existing.available_delta_cents
                IS DISTINCT FROM p_available_delta
            OR v_existing.reserved_delta_cents
                IS DISTINCT FROM p_reserved_delta
            OR v_existing.deficit_delta_cents
                IS DISTINCT FROM p_deficit_delta
            OR v_existing.reference_type
                IS DISTINCT FROM p_reference_type
            OR v_existing.reference_id
                IS DISTINCT FROM p_reference_id
            OR v_existing.actor_user_id
                IS DISTINCT FROM p_actor_user_id
        THEN
            RAISE EXCEPTION 'FINANCIAL_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_existing.id;
    END IF;

    -- Restrict permitted movement patterns.

    CASE p_entry_type

        WHEN 'reversal' THEN
            IF p_available_delta > 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta < 0
                OR (
                    p_available_delta = 0
                    AND p_deficit_delta = 0
                )
            THEN
                RAISE EXCEPTION 'INVALID_REVERSAL_MOVEMENT';
            END IF;

        WHEN 'funding' THEN
            IF p_available_delta < 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta > 0
                OR (
                    p_available_delta = 0
                    AND p_deficit_delta = 0
                )
            THEN
                RAISE EXCEPTION 'INVALID_FUNDING_MOVEMENT';
            END IF;

        WHEN 'reserve' THEN
            IF p_available_delta >= 0
                OR p_reserved_delta <= 0
                OR p_available_delta::numeric
                    + p_reserved_delta::numeric <> 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_RESERVE_MOVEMENT';
            END IF;

            IF v_wallet.deficit_cents > 0 THEN
                RAISE EXCEPTION 'OUTSTANDING_WALLET_DEFICIT';
            END IF;

        WHEN 'capture' THEN
            IF p_available_delta <> 0
                OR p_reserved_delta >= 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_CAPTURE_MOVEMENT';
            END IF;

        WHEN 'release' THEN
            IF p_available_delta < 0
                OR p_reserved_delta >= 0
                OR p_deficit_delta > 0
                OR p_available_delta::numeric
                    + p_reserved_delta::numeric
                    - p_deficit_delta::numeric <> 0
            THEN
                RAISE EXCEPTION 'INVALID_RELEASE_MOVEMENT';
            END IF;

        WHEN 'profit_credit' THEN
            IF v_wallet.wallet_type <> 'business'
                OR p_available_delta < 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta > 0
                OR (
                    p_available_delta = 0
                    AND p_deficit_delta = 0
                )
                OR p_reference_type <> 'commercial_transaction'
            THEN
                RAISE EXCEPTION 'INVALID_PROFIT_CREDIT_MOVEMENT';
            END IF;

        WHEN 'transfer_out' THEN
            IF p_available_delta >= 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_TRANSFER_OUT_MOVEMENT';
            END IF;

            IF v_wallet.deficit_cents > 0 THEN
                RAISE EXCEPTION 'OUTSTANDING_WALLET_DEFICIT';
            END IF;

        WHEN 'transfer_in' THEN
            IF p_available_delta <= 0
                OR p_reserved_delta <> 0
                OR p_deficit_delta <> 0
            THEN
                RAISE EXCEPTION 'INVALID_TRANSFER_IN_MOVEMENT';
            END IF;

            IF v_wallet.deficit_cents > 0 THEN
                RAISE EXCEPTION 'OUTSTANDING_WALLET_DEFICIT';
            END IF;

        ELSE
            RAISE EXCEPTION 'FINANCIAL_OPERATION_NOT_ENABLED';

    END CASE;

    v_available :=
        v_wallet.available_cents + p_available_delta;

    v_reserved :=
        v_wallet.reserved_cents + p_reserved_delta;

    v_deficit :=
        v_wallet.deficit_cents + p_deficit_delta;

    IF v_available < 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_AVAILABLE_CREDIT';
    END IF;

    IF v_reserved < 0 THEN
        RAISE EXCEPTION 'INSUFFICIENT_RESERVED_CREDIT';
    END IF;

    IF v_deficit < 0 THEN
        RAISE EXCEPTION 'INVALID_DEFICIT_BALANCE';
    END IF;

    IF v_deficit > 0 AND v_available > 0 THEN
        RAISE EXCEPTION 'DEFICIT_SETTLEMENT_REQUIRED';
    END IF;

    -- Balance and ledger updates are atomic.

    UPDATE public.commercial_wallets
    SET available_cents = v_available,
        reserved_cents = v_reserved,
        deficit_cents = v_deficit,
        updated_at = now()
    WHERE id = p_wallet_id;

    INSERT INTO public.commercial_credit_ledger (
        wallet_id,
        operation_id,
        entry_type,
        available_delta_cents,
        reserved_delta_cents,
        deficit_delta_cents,
        available_after_cents,
        reserved_after_cents,
        deficit_after_cents,
        reference_type,
        reference_id,
        actor_user_id
    )
    VALUES (
        p_wallet_id,
        p_operation_id,
        p_entry_type,
        p_available_delta,
        p_reserved_delta,
        p_deficit_delta,
        v_available,
        v_reserved,
        v_deficit,
        p_reference_type,
        p_reference_id,
        p_actor_user_id
    )
    RETURNING id INTO v_entry_id;

    RETURN v_entry_id;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_apply_wallet_movement(
        uuid, uuid, text, bigint, bigint, bigint,
        text, text, uuid
    )
FROM PUBLIC, anon, authenticated, service_role;


-- Protect immutable wholesale price snapshots.

CREATE OR REPLACE FUNCTION public.commercial_protect_transaction()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    -- Transaction identity and financial snapshots are immutable.
    IF ROW(
        NEW.id,
        NEW.account_id,
        NEW.wallet_id,
        NEW.created_by,
        NEW.request_id,
        NEW.product_id,
        NEW.supplier,
        NEW.supplier_environment,
        NEW.supplier_product_id,
        NEW.product_name,
        NEW.carrier,
        NEW.product_type,
        NEW.recipient_phone,
        NEW.recipient_benefits,
        NEW.currency,
        NEW.supplier_cost_cents,
        NEW.supplier_fee_cents,
        NEW.purchase_cents,
        NEW.boulio_wholesale_cents,
        NEW.selling_cents,
        NEW.supplier_external_reference,
        NEW.reservation_ledger_id,
        NEW.created_at
    ) IS DISTINCT FROM ROW(
        OLD.id,
        OLD.account_id,
        OLD.wallet_id,
        OLD.created_by,
        OLD.request_id,
        OLD.product_id,
        OLD.supplier,
        OLD.supplier_environment,
        OLD.supplier_product_id,
        OLD.product_name,
        OLD.carrier,
        OLD.product_type,
        OLD.recipient_phone,
        OLD.recipient_benefits,
        OLD.currency,
        OLD.supplier_cost_cents,
        OLD.supplier_fee_cents,
        OLD.purchase_cents,
        OLD.boulio_wholesale_cents,
        OLD.selling_cents,
        OLD.supplier_external_reference,
        OLD.reservation_ledger_id,
        OLD.created_at
    ) THEN
        RAISE EXCEPTION
            'COMMERCIAL_TRANSACTION_SNAPSHOT_IMMUTABLE';
    END IF;

    -- Terminal transactions cannot be modified.
    IF OLD.status IN ('completed', 'failed') THEN
        RAISE EXCEPTION
            'COMMERCIAL_TRANSACTION_TERMINAL';
    END IF;

    -- Supplier transaction identifiers are write-once.
    IF OLD.supplier_transaction_id IS NOT NULL
       AND NEW.supplier_transaction_id
           IS DISTINCT FROM OLD.supplier_transaction_id THEN
        RAISE EXCEPTION
            'COMMERCIAL_SUPPLIER_TRANSACTION_ID_IMMUTABLE';
    END IF;

    -- Settlement ledger references are write-once.
    IF OLD.settlement_ledger_id IS NOT NULL
       AND NEW.settlement_ledger_id
           IS DISTINCT FROM OLD.settlement_ledger_id THEN
        RAISE EXCEPTION
            'COMMERCIAL_SETTLEMENT_REFERENCE_IMMUTABLE';
    END IF;

    -- Only explicitly permitted lifecycle transitions.
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NOT (
            (
                OLD.status = 'reserved'
                AND NEW.status IN (
                    'processing',
                    'failed'
                )
            )
            OR
            (
                OLD.status = 'processing'
                AND NEW.status IN (
                    'completed',
                    'failed',
                    'unresolved'
                )
            )
            OR
            (
                OLD.status = 'unresolved'
                AND NEW.status IN (
                    'completed',
                    'failed'
                )
            )
        ) THEN
            RAISE EXCEPTION
                'INVALID_COMMERCIAL_TRANSACTION_TRANSITION';
        END IF;
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();

    RETURN NEW;
END;
$function$;

-- Standard sale profit attribution.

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
    v_boulio_wholesale_cents bigint;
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

    -- Resolve pricing from the authenticated seller's wallet.
    IF v_agent_id IS NOT NULL THEN
        SELECT
            (
                public.commercial_calculate_wholesale_price(
                    p_product_id, v_environment
                ) * 100
            )::bigint,
            (
                public.commercial_calculate_agent_wholesale_price(
                    p_account_id, v_agent_id,
                    p_product_id, v_environment
                ) * 100
            )::bigint,
            (
                public.commercial_calculate_agent_retail_price(
                    p_account_id, v_agent_id,
                    p_product_id, v_environment
                ) * 100
            )::bigint
        INTO
            v_boulio_wholesale_cents,
            v_purchase_cents,
            v_selling_cents;
    ELSE
        SELECT
            (
                public.commercial_calculate_wholesale_price(
                    p_product_id, v_environment
                ) * 100
            )::bigint,
            (
                public.commercial_calculate_account_price(
                    p_account_id, p_product_id,
                    v_environment, 'customer_sale'
                ) * 100
            )::bigint
        INTO
            v_purchase_cents,
            v_selling_cents;

        v_boulio_wholesale_cents := NULL;
    END IF;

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
        boulio_wholesale_cents,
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
        v_boulio_wholesale_cents,
        v_purchase_cents,
        v_selling_cents,
        v_ledger_id
    );

    RETURN v_transaction_id;
END;
$$;

-- Reprocessed sale profit attribution.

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
    v_agent_id uuid;
    v_boulio_wholesale_cents bigint;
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

    SELECT id, agent_id
    INTO v_wallet_id, v_agent_id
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

    -- Preserve the original transaction accounting model.
    IF v_original.boulio_wholesale_cents IS NOT NULL THEN

        IF v_agent_id IS NULL THEN
            RAISE EXCEPTION 'REPROCESSING_WALLET_CHANGED';
        END IF;

        SELECT
            (
                public.commercial_calculate_wholesale_price(
                    p_product_id, v_environment
                ) * 100
            )::bigint,
            (
                public.commercial_calculate_agent_wholesale_price(
                    p_account_id, v_agent_id,
                    p_product_id, v_environment
                ) * 100
            )::bigint,
            (
                public.commercial_calculate_agent_retail_price(
                    p_account_id, v_agent_id,
                    p_product_id, v_environment
                ) * 100
            )::bigint
        INTO
            v_boulio_wholesale_cents,
            v_purchase_cents,
            v_selling_cents;

        IF v_boulio_wholesale_cents
                IS DISTINCT FROM v_original.boulio_wholesale_cents
            OR v_purchase_cents
                IS DISTINCT FROM v_original.purchase_cents
            OR v_selling_cents
                IS DISTINCT FROM v_original.selling_cents
        THEN
            RAISE EXCEPTION 'COMMERCIAL_PRICE_CHANGED';
        END IF;

    ELSE
        v_boulio_wholesale_cents := NULL;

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
        boulio_wholesale_cents,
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
        v_boulio_wholesale_cents,
        v_purchase_cents,
        v_selling_cents,
        v_ledger_id
    );

    RETURN v_transaction_id;
END;
$$;

-- Atomic operator profit settlement.

CREATE OR REPLACE FUNCTION public.commercial_settle_transaction(p_transaction_id uuid, p_outcome text, p_failure_code text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_account_id uuid;
    v_transaction public.commercial_transactions%ROWTYPE;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_reservation public.commercial_credit_ledger%ROWTYPE;

    v_settlement_id uuid;
    v_operation_id uuid;
    v_deficit_recovery bigint := 0;
    v_available_delta bigint := 0;
    v_entry_type text;
    v_operator_wallet_id uuid;
    v_operator_wallet public.commercial_wallets%ROWTYPE;
    v_operator_profit bigint := 0;
    v_operator_deficit_recovery bigint := 0;

BEGIN
    IF p_transaction_id IS NULL
       OR p_outcome IS NULL
       OR p_outcome NOT IN ('completed', 'failed') THEN
        RAISE EXCEPTION 'INVALID_SETTLEMENT_REQUEST';
    END IF;

    IF (
        p_outcome = 'failed'
        AND NULLIF(trim(p_failure_code), '') IS NULL
    ) OR (
        p_outcome = 'completed'
        AND p_failure_code IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'INVALID_SETTLEMENT_FAILURE_CODE';
    END IF;

    SELECT account_id INTO v_account_id
    FROM public.commercial_transactions
    WHERE id = p_transaction_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_TRANSACTION_NOT_FOUND';
    END IF;

    -- Serialize against reservations for the same account.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_sale:' || v_account_id::text,
            0
        )
    );

    -- Settlement remains possible for restricted accounts.
    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
    FOR UPDATE;

    SELECT * INTO STRICT v_transaction
    FROM public.commercial_transactions
    WHERE id = p_transaction_id
    FOR UPDATE;

    IF (pg_catalog.current_database() = 'boulio_sandbox'
        AND v_transaction.supplier_environment <> 'preproduction')
       OR (pg_catalog.current_database() <> 'boulio_sandbox'
        AND v_transaction.supplier_environment <> 'production')
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_BLOCKED';
    END IF;

    -- Matching terminal retries return the original ledger ID.
    IF v_transaction.status IN ('completed', 'failed') THEN
        IF v_transaction.status IS DISTINCT FROM p_outcome
           OR v_transaction.failure_code
               IS DISTINCT FROM p_failure_code THEN
            RAISE EXCEPTION 'SETTLEMENT_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_transaction.settlement_ledger_id;
    END IF;

    IF p_outcome = 'completed' THEN
        IF v_transaction.status NOT IN (
            'processing', 'unresolved'
        ) THEN
            RAISE EXCEPTION 'INVALID_CAPTURE_STATE';
        END IF;

        IF NULLIF(
            trim(v_transaction.supplier_transaction_id), ''
        ) IS NULL THEN
            RAISE EXCEPTION 'SUPPLIER_TRANSACTION_ID_REQUIRED';
        END IF;
    END IF;

    -- Resolve operator profit from immutable sale economics.
    IF p_outcome = 'completed'
        AND v_transaction.boulio_wholesale_cents IS NOT NULL
    THEN
        v_operator_profit := v_transaction.operator_margin_cents;

        IF v_operator_profit IS NULL OR v_operator_profit < 0 THEN
            RAISE EXCEPTION 'INVALID_OPERATOR_PROFIT';
        END IF;

        IF v_operator_profit > 0 THEN
            SELECT id INTO STRICT v_operator_wallet_id
            FROM public.commercial_wallets
            WHERE account_id = v_account_id
              AND wallet_type = 'business'
              AND currency = 'USD';

            IF v_operator_wallet_id = v_transaction.wallet_id THEN
                RAISE EXCEPTION 'PROFIT_WALLET_MISMATCH';
            END IF;
        END IF;
    END IF;

    -- Lock affected wallets in deterministic ID order.
    PERFORM 1
    FROM public.commercial_wallets
    WHERE id = v_transaction.wallet_id
       OR id = v_operator_wallet_id
    ORDER BY id
    FOR UPDATE;

    SELECT * INTO STRICT v_wallet
    FROM public.commercial_wallets
    WHERE id = v_transaction.wallet_id
    FOR UPDATE;

    IF v_wallet.account_id IS DISTINCT FROM v_account_id
       OR v_wallet.wallet_type NOT IN ('business', 'agent')
       OR v_wallet.currency <> 'USD' THEN
        RAISE EXCEPTION 'SETTLEMENT_WALLET_MISMATCH';
    END IF;

    SELECT * INTO STRICT v_reservation
    FROM public.commercial_credit_ledger
    WHERE id = v_transaction.reservation_ledger_id;

    -- Verify that this transaction owns its reservation.
    IF v_reservation.wallet_id
           IS DISTINCT FROM v_transaction.wallet_id
       OR v_reservation.operation_id
           IS DISTINCT FROM v_transaction.id
       OR v_reservation.entry_type <> 'reserve'
       OR v_reservation.reference_type <> 'commercial_transaction'
       OR v_reservation.reference_id
           IS DISTINCT FROM v_transaction.id::text
       OR v_reservation.available_delta_cents
           <> -v_transaction.purchase_cents
       OR v_reservation.reserved_delta_cents
           <> v_transaction.purchase_cents
       OR v_reservation.deficit_delta_cents <> 0 THEN
        RAISE EXCEPTION 'INVALID_TRANSACTION_RESERVATION';
    END IF;

    IF p_outcome = 'completed' THEN
        v_entry_type := 'capture';
    ELSE
        v_entry_type := 'release';

        -- Released credit must repay deficits first.
        v_deficit_recovery := LEAST(
            v_transaction.purchase_cents,
            v_wallet.deficit_cents
        );

        v_available_delta :=
            v_transaction.purchase_cents - v_deficit_recovery;
    END IF;

    -- Reservation and settlement require separate operation IDs.
    v_operation_id := pg_catalog.gen_random_uuid();

    v_settlement_id :=
        public.commercial_apply_wallet_movement(
            v_transaction.wallet_id,
            v_operation_id,
            v_entry_type,
            v_available_delta,
            -v_transaction.purchase_cents,
            -v_deficit_recovery,
            'commercial_transaction',
            v_transaction.id::text,
            NULL
        );

    -- New accounting snapshots belong only to agent sales.
    IF v_transaction.boulio_wholesale_cents IS NOT NULL
        AND v_wallet.wallet_type <> 'agent'
    THEN
        RAISE EXCEPTION 'PROFIT_SOURCE_WALLET_MISMATCH';
    END IF;

    -- Credit operator profit only after successful capture.
    -- Both movements remain inside the same transaction.
    IF p_outcome = 'completed'
        AND v_operator_profit > 0
    THEN
        SELECT * INTO STRICT v_operator_wallet
        FROM public.commercial_wallets
        WHERE id = v_operator_wallet_id
        FOR UPDATE;

        v_operator_deficit_recovery := LEAST(
            v_operator_profit,
            v_operator_wallet.deficit_cents
        );

        PERFORM public.commercial_apply_wallet_movement(
            v_operator_wallet_id,
            v_transaction.id,
            'profit_credit',
            v_operator_profit - v_operator_deficit_recovery,
            0,
            -v_operator_deficit_recovery,
            'commercial_transaction',
            v_transaction.id::text,
            NULL
        );
    END IF;

    UPDATE public.commercial_transactions
    SET status = p_outcome,
        settlement_ledger_id = v_settlement_id,
        failure_code = p_failure_code,
        completed_at = CASE
            WHEN p_outcome = 'completed'
            THEN pg_catalog.clock_timestamp()
            ELSE NULL
        END
    WHERE id = v_transaction.id;

    RETURN v_settlement_id;
END;
$function$;

COMMIT;
