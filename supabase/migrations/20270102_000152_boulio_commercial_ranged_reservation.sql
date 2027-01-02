BEGIN;

ALTER TABLE public.commercial_activation_controls
    ADD COLUMN ranged_sales_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.commercial_ranged_authorizations
    DROP CONSTRAINT commercial_ranged_authorizations_status_check;

ALTER TABLE public.commercial_ranged_authorizations
    ADD CONSTRAINT commercial_ranged_authorizations_status_check
    CHECK (status IN (
        'pending',
        'authorizing',
        'authorization_unknown',
        'authorized',
        'cancelling',
        'cancellation_unknown',
        'cancelled',
        'rejected',
        'confirmation_claimed'
    ));

ALTER TABLE public.commercial_ranged_authorizations
    ADD CONSTRAINT commercial_ranged_confirmation_snapshot_check
    CHECK (
        status <> 'confirmation_claimed'
        OR selling_cents IS NOT NULL
    );

-- Preserve the original fixed-product guard.
DROP TRIGGER commercial_require_fixed_product
ON public.commercial_transactions;

CREATE TRIGGER commercial_require_fixed_product
BEFORE INSERT ON public.commercial_transactions
FOR EACH ROW
WHEN (NEW.ranged_authorization_id IS NULL)
EXECUTE FUNCTION public.commercial_assert_fixed_product();

-- Separate guard for ranged transactions.
CREATE FUNCTION public.commercial_assert_ranged_transaction()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_activation_controls
        WHERE singleton = true
            AND ranged_sales_enabled = true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_RANGED_SALES_DISABLED';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_ranged_authorizations a
        JOIN public.commercial_supplier_ranged_products p
            ON p.id = a.ranged_product_id
        JOIN public.commercial_wallets w
            ON w.id = NEW.wallet_id
        JOIN public.commercial_credit_ledger l
            ON l.id = NEW.reservation_ledger_id
        WHERE a.id = NEW.ranged_authorization_id
            AND a.status = 'confirmation_claimed'
            AND a.expires_at > pg_catalog.clock_timestamp()
            AND a.account_id = NEW.account_id
            AND a.created_by = NEW.created_by
            AND a.request_id = NEW.request_id
            AND a.supplier_environment = NEW.supplier_environment
            AND a.supplier_external_reference =
                NEW.supplier_external_reference
            AND a.supplier_transaction_id =
                NEW.supplier_transaction_id
            AND a.recipient_phone = NEW.recipient_phone
            AND a.supplier_cost_cents = NEW.supplier_cost_cents
            AND a.supplier_fee_cents = NEW.supplier_fee_cents
            AND a.purchase_cents = NEW.purchase_cents
            AND a.selling_cents = NEW.selling_cents
            AND NEW.boulio_wholesale_cents IS NOT DISTINCT FROM
                CASE WHEN a.agent_id IS NULL
                    THEN NULL::bigint
                    ELSE a.boulio_wholesale_cents END
            AND p.supplier = NEW.supplier
            AND p.supplier_environment = NEW.supplier_environment
            AND p.supplier_product_id = NEW.supplier_product_id
            AND p.carrier = NEW.carrier
            AND NEW.product_type = 'airtime'
            AND NEW.product_id IS NULL
            AND NEW.status = 'processing'
            AND NEW.recipient_benefits = jsonb_build_array(
                jsonb_build_object(
                    'type', 'CREDITS',
                    'unit', 'HTG',
                    'unit_type', 'CURRENCY',
                    'amount', jsonb_build_object(
                        'total_including_tax', a.recipient_htg
                    )
                )
            )
            AND w.account_id = a.account_id
            AND w.agent_id IS NOT DISTINCT FROM a.agent_id
            AND w.wallet_type = CASE
                WHEN a.agent_id IS NULL THEN 'business'
                ELSE 'agent' END
            AND w.currency = 'USD'
            AND l.wallet_id = NEW.wallet_id
            AND l.operation_id = NEW.id
            AND l.entry_type = 'reserve'
            AND l.reference_type = 'commercial_transaction'
            AND l.reference_id = NEW.id::text
            AND l.available_delta_cents = -NEW.purchase_cents
            AND l.reserved_delta_cents = NEW.purchase_cents
            AND l.deficit_delta_cents = 0
    ) THEN
        RAISE EXCEPTION 'INVALID_RANGED_TRANSACTION_SNAPSHOT';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER commercial_require_ranged_authorization
BEFORE INSERT ON public.commercial_transactions
FOR EACH ROW
WHEN (NEW.ranged_authorization_id IS NOT NULL)
EXECUTE FUNCTION public.commercial_assert_ranged_transaction();

CREATE FUNCTION public.commercial_prepare_ranged_confirmation(
    p_user_id uuid,
    p_authorization_id uuid,
    p_expected_purchase_cents bigint,
    p_expected_selling_cents bigint,
    p_expected_recipient_htg numeric,
    p_environment text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_auth public.commercial_ranged_authorizations%ROWTYPE;
    v_product public.commercial_supplier_ranged_products%ROWTYPE;
    v_transaction public.commercial_transactions%ROWTYPE;
    v_wallet_id uuid;
    v_transaction_id uuid;
    v_ledger_id uuid;
    v_agent_id uuid;
    v_prices jsonb;
    v_previous_sub text;
    v_previous_claims text;
    v_claimed boolean := false;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_activation_controls
        WHERE singleton = true
            AND ranged_sales_enabled = true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_RANGED_SALES_DISABLED';
    END IF;

    IF p_environment IS DISTINCT FROM
        public.commercial_sale_environment()
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_MISMATCH';
    END IF;

    SELECT *
    INTO v_auth
    FROM public.commercial_ranged_authorizations
    WHERE id = p_authorization_id;

    IF NOT FOUND
        OR p_user_id IS NULL
        OR v_auth.created_by IS DISTINCT FROM p_user_id
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'commercial_sale:' || v_auth.account_id::text, 0
        )
    );

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_auth.account_id
        AND status = 'active'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    SELECT *
    INTO STRICT v_auth
    FROM public.commercial_ranged_authorizations
    WHERE id = p_authorization_id
    FOR UPDATE;

    IF v_auth.supplier_environment IS DISTINCT FROM p_environment THEN
        RAISE EXCEPTION 'COMMERCIAL_SUPPLIER_ENVIRONMENT_MISMATCH';
    END IF;

    v_previous_sub := current_setting('request.jwt.claim.sub', true);
    v_previous_claims := current_setting('request.jwt.claims', true);

    PERFORM set_config(
        'request.jwt.claim.sub', p_user_id::text, true
    );

    PERFORM set_config(
        'request.jwt.claims',
        jsonb_build_object(
            'sub', p_user_id::text,
            'role', 'authenticated'
        )::text,
        true
    );

    IF public.commercial_has_access(
        v_auth.account_id, false
    ) IS NOT TRUE THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    IF public.commercial_has_access(
        v_auth.account_id, true
    ) IS TRUE THEN
        v_agent_id := NULL;
    ELSE
        SELECT a.id
        INTO STRICT v_agent_id
        FROM public.commercial_agents a
        JOIN public.commercial_memberships m
            ON m.id = a.membership_id
            AND m.account_id = a.operator_account_id
        WHERE a.operator_account_id = v_auth.account_id
            AND m.user_id = p_user_id
            AND m.role = 'agent'
            AND m.status = 'active'
            AND a.status = 'active';
    END IF;

    IF v_agent_id IS DISTINCT FROM v_auth.agent_id THEN
        RAISE EXCEPTION 'COMMERCIAL_SELLER_REQUIRED';
    END IF;

    IF p_expected_selling_cents IS NULL
        OR p_expected_selling_cents
            IS DISTINCT FROM v_auth.selling_cents
        OR p_expected_recipient_htg IS NULL
        OR p_expected_recipient_htg
            IS DISTINCT FROM v_auth.recipient_htg
        OR (
            p_expected_purchase_cents IS NOT NULL
            AND p_expected_purchase_cents
                IS DISTINCT FROM v_auth.purchase_cents
        )
        OR (
            p_expected_purchase_cents IS NULL
            AND (
                v_agent_id IS NULL
                OR EXISTS (
                    SELECT 1
                    FROM public.commercial_operator_pricing_settings
                    WHERE account_id = v_auth.account_id
                        AND show_operator_profit_to_agents = true
                )
            )
        )
    THEN
        RAISE EXCEPTION 'COMMERCIAL_PRICE_CHANGED';
    END IF;

    SELECT *
    INTO v_transaction
    FROM public.commercial_transactions
    WHERE account_id = v_auth.account_id
        AND request_id = v_auth.request_id;

    IF FOUND THEN
        IF v_transaction.ranged_authorization_id
            IS DISTINCT FROM v_auth.id
        THEN
            RAISE EXCEPTION 'TRANSACTION_IDEMPOTENCY_CONFLICT';
        END IF;
    ELSE
        IF v_auth.status <> 'authorized'
            OR v_auth.expires_at <= pg_catalog.clock_timestamp()
        THEN
            RAISE EXCEPTION 'RANGED_AUTHORIZATION_NOT_AVAILABLE';
        END IF;

        PERFORM public.commercial_assert_spending_allowed(
            v_auth.account_id
        );

        SELECT *
        INTO STRICT v_product
        FROM public.commercial_supplier_ranged_products
        WHERE id = v_auth.ranged_product_id
            AND supplier_environment = p_environment
        FOR SHARE;

        -- Reject stale pricing rather than silently repricing.
        v_prices := public.commercial_calculate_ranged_quote_prices(
            v_auth.account_id,
            v_auth.agent_id,
            v_auth.ranged_product_id,
            p_environment,
            v_auth.supplier_cost_cents,
            v_auth.supplier_fee_cents
        );

        IF (v_prices->>'purchase_cents')::bigint
                IS DISTINCT FROM v_auth.purchase_cents
            OR (v_prices->>'selling_cents')::bigint
                IS DISTINCT FROM v_auth.selling_cents
            OR (v_prices->>'boulio_wholesale_cents')::bigint
                IS DISTINCT FROM v_auth.boulio_wholesale_cents
        THEN
            RAISE EXCEPTION 'COMMERCIAL_PRICE_CHANGED';
        END IF;

        SELECT id
        INTO v_wallet_id
        FROM public.commercial_wallets
        WHERE account_id = v_auth.account_id
            AND agent_id IS NOT DISTINCT FROM v_agent_id
            AND wallet_type = CASE
                WHEN v_agent_id IS NULL THEN 'business'
                ELSE 'agent' END
            AND currency = 'USD';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'COMMERCIAL_WALLET_NOT_FOUND';
        END IF;

        v_transaction_id := gen_random_uuid();

        v_ledger_id := public.commercial_apply_wallet_movement(
            v_wallet_id,
            v_transaction_id,
            'reserve',
            -v_auth.purchase_cents,
            v_auth.purchase_cents,
            0,
            'commercial_transaction',
            v_transaction_id::text,
            p_user_id
        );

        UPDATE public.commercial_ranged_authorizations
        SET status = 'confirmation_claimed',
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_auth.id;

        INSERT INTO public.commercial_transactions(
            id, account_id, wallet_id, created_by, request_id,
            ranged_authorization_id,
            supplier, supplier_environment, supplier_product_id,
            product_name, carrier, product_type,
            recipient_phone, recipient_benefits, currency,
            supplier_cost_cents, supplier_fee_cents,
            boulio_wholesale_cents, purchase_cents, selling_cents,
            supplier_external_reference, supplier_transaction_id,
            reservation_ledger_id, status
        ) VALUES (
            v_transaction_id,
            v_auth.account_id,
            v_wallet_id,
            p_user_id,
            v_auth.request_id,
            v_auth.id,
            'dtone',
            p_environment,
            v_product.supplier_product_id,
            v_product.product_name,
            v_product.carrier,
            'airtime',
            v_auth.recipient_phone,
            jsonb_build_array(
                jsonb_build_object(
                    'type', 'CREDITS',
                    'unit', 'HTG',
                    'unit_type', 'CURRENCY',
                    'amount', jsonb_build_object(
                        'total_including_tax', v_auth.recipient_htg
                    )
                )
            ),
            'USD',
            v_auth.supplier_cost_cents,
            v_auth.supplier_fee_cents,
            CASE WHEN v_agent_id IS NULL
                THEN NULL
                ELSE v_auth.boulio_wholesale_cents END,
            v_auth.purchase_cents,
            v_auth.selling_cents,
            v_auth.supplier_external_reference,
            v_auth.supplier_transaction_id,
            v_ledger_id,
            'processing'
        )
        RETURNING * INTO v_transaction;

        v_claimed := true;
    END IF;

    PERFORM set_config(
        'request.jwt.claim.sub', COALESCE(v_previous_sub, ''), true
    );

    PERFORM set_config(
        'request.jwt.claims', COALESCE(v_previous_claims, ''), true
    );

    RETURN jsonb_build_object(
        'transaction_id', v_transaction.id,
        'status', v_transaction.status,
        'confirmation_claimed', v_claimed,
        'supplier_environment', v_transaction.supplier_environment,
        'supplier_transaction_id', v_transaction.supplier_transaction_id,
        'supplier_external_reference',
            v_transaction.supplier_external_reference,
        'expires_at', v_auth.expires_at
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_assert_ranged_transaction()
FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION
    public.commercial_prepare_ranged_confirmation(
        uuid, uuid, bigint, bigint, numeric, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_prepare_ranged_confirmation(
        uuid, uuid, bigint, bigint, numeric, text
    )
TO service_role;

COMMIT;
