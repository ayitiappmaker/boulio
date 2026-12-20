BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_apply_funding_refund(
    p_funding_id uuid,
    p_refund_id text,
    p_event_id text,
    p_payment_intent_id text,
    p_amount_cents bigint,
    p_currency text,
    p_environment text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_funding public.commercial_credit_fundings%ROWTYPE;
    v_existing public.commercial_funding_refunds%ROWTYPE;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_refund_id uuid;
    v_ledger_id uuid;
    v_refunded bigint;
    v_dispute_losses bigint;
    v_deduction bigint;
BEGIN
    v_environment :=
        public.commercial_funding_environment();

    IF v_environment IS NULL THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    IF p_refund_id IS NULL
       OR p_refund_id !~ '^re_[A-Za-z0-9]+$'
       OR p_event_id IS NULL
       OR btrim(p_event_id) = ''
       OR p_amount_cents IS NULL
       OR p_amount_cents <= 0
       OR p_currency IS DISTINCT FROM 'usd'
       OR p_environment IS DISTINCT FROM v_environment
    THEN
        RAISE EXCEPTION 'INVALID_REFUND_EVIDENCE';
    END IF;

    SELECT *
    INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
    FOR UPDATE;

    IF p_payment_intent_id IS NULL
       OR p_payment_intent_id IS DISTINCT FROM
          v_funding.stripe_payment_intent_id
       OR p_environment IS DISTINCT FROM
          v_funding.stripe_environment
    THEN
        RAISE EXCEPTION 'REFUND_PAYMENT_MISMATCH';
    END IF;

    IF v_funding.status <> 'credited' THEN
        RAISE EXCEPTION 'REFUND_FUNDING_NOT_CREDITED';
    END IF;

    SELECT *
    INTO v_existing
    FROM public.commercial_funding_refunds
    WHERE stripe_environment = p_environment
      AND stripe_refund_id = p_refund_id;

    IF FOUND THEN
        IF v_existing.funding_id <> p_funding_id
           OR v_existing.amount_cents <> p_amount_cents
           OR v_existing.stripe_payment_intent_id
              <> p_payment_intent_id
        THEN
            RAISE EXCEPTION 'REFUND_IDEMPOTENCY_CONFLICT';
        END IF;

        RETURN v_existing.id;
    END IF;

    SELECT COALESCE(SUM(amount_cents), 0)
    INTO v_refunded
    FROM public.commercial_funding_refunds
    WHERE funding_id = p_funding_id;

    SELECT COALESCE(SUM(amount_cents), 0)
    INTO v_dispute_losses
    FROM public.commercial_funding_disputes
    WHERE funding_id = p_funding_id
      AND status = 'lost'
      AND reconciliation_status = 'reconciled';

    IF p_amount_cents >
       v_funding.credit_cents
       - v_refunded
       - v_dispute_losses
    THEN
        RAISE EXCEPTION 'REFUND_EXCEEDS_FUNDING';
    END IF;

    SELECT *
    INTO STRICT v_wallet
    FROM public.commercial_wallets
    WHERE account_id = v_funding.account_id
      AND wallet_type = 'business'
    FOR UPDATE;

    v_deduction := LEAST(
        v_wallet.available_cents,
        p_amount_cents
    );

    INSERT INTO public.commercial_funding_refunds (
        funding_id,
        stripe_refund_id,
        stripe_event_id,
        stripe_environment,
        stripe_payment_intent_id,
        amount_cents,
        currency
    )
    VALUES (
        p_funding_id,
        p_refund_id,
        p_event_id,
        p_environment,
        p_payment_intent_id,
        p_amount_cents,
        'USD'
    )
    RETURNING id INTO v_refund_id;

    v_ledger_id :=
        public.commercial_apply_wallet_movement(
            v_wallet.id,
            v_refund_id,
            'reversal',
            -v_deduction,
            0,
            p_amount_cents - v_deduction,
            'commercial_funding_refund',
            v_refund_id::text,
            NULL
        );

    UPDATE public.commercial_funding_refunds
    SET ledger_id = v_ledger_id
    WHERE id = v_refund_id;

    RETURN v_refund_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.commercial_reconcile_funding_dispute(
    p_funding_id uuid,
    p_dispute_id text,
    p_event_id text,
    p_event_created bigint,
    p_payment_intent_id text,
    p_amount_cents bigint,
    p_currency text,
    p_environment text,
    p_status text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_account_id uuid;
    v_funding public.commercial_credit_fundings%ROWTYPE;
    v_dispute public.commercial_funding_disputes%ROWTYPE;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_refunded bigint;
    v_other_losses bigint;
    v_deduction bigint;
    v_ledger_id uuid;
BEGIN
    v_environment :=
        public.commercial_funding_environment();

    IF v_environment IS NULL THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    IF p_dispute_id IS NULL
       OR p_dispute_id !~ '^dp_[A-Za-z0-9]+$'
       OR p_event_id IS NULL
       OR btrim(p_event_id) = ''
       OR p_event_created IS NULL
       OR p_event_created <= 0
       OR p_amount_cents IS NULL
       OR p_amount_cents <= 0
       OR p_currency IS DISTINCT FROM 'usd'
       OR p_environment IS DISTINCT FROM v_environment
       OR p_status IS NULL
       OR p_status NOT IN ('open', 'won', 'lost')
    THEN
        RAISE EXCEPTION 'INVALID_DISPUTE_EVIDENCE';
    END IF;

    SELECT account_id
    INTO STRICT v_account_id
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id;

    -- Account first, then funding, then wallet.
    -- Spending authorization must follow this order.

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = v_account_id
    FOR UPDATE;

    SELECT *
    INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
    FOR UPDATE;

    IF p_payment_intent_id IS NULL
       OR p_payment_intent_id IS DISTINCT FROM
          v_funding.stripe_payment_intent_id
       OR p_environment IS DISTINCT FROM
          v_funding.stripe_environment
       OR p_amount_cents > v_funding.credit_cents
    THEN
        RAISE EXCEPTION 'DISPUTE_PAYMENT_MISMATCH';
    END IF;

    SELECT *
    INTO v_dispute
    FROM public.commercial_funding_disputes
    WHERE stripe_environment = p_environment
      AND stripe_dispute_id = p_dispute_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_dispute.funding_id <> p_funding_id
           OR v_dispute.amount_cents <> p_amount_cents
           OR v_dispute.stripe_payment_intent_id
              <> p_payment_intent_id
        THEN
            RAISE EXCEPTION 'DISPUTE_IDENTITY_CONFLICT';
        END IF;

        IF p_event_created <
           v_dispute.last_stripe_event_created
        THEN
            RETURN v_dispute.id;
        END IF;

        IF v_dispute.status IN ('won', 'lost')
           AND v_dispute.status <> p_status
        THEN
            RAISE EXCEPTION 'DISPUTE_OUTCOME_CONFLICT';
        END IF;

        IF v_dispute.status = p_status
           AND v_dispute.reconciliation_status = 'reconciled'
        THEN
            RETURN v_dispute.id;
        END IF;

    ELSE
        INSERT INTO public.commercial_funding_disputes (
            funding_id,
            stripe_dispute_id,
            stripe_payment_intent_id,
            stripe_environment,
            amount_cents,
            currency,
            status,
            reconciliation_status,
            last_stripe_event_id,
            last_stripe_event_created
        )
        VALUES (
            p_funding_id,
            p_dispute_id,
            p_payment_intent_id,
            p_environment,
            p_amount_cents,
            'USD',
            p_status,
            'pending',
            p_event_id,
            p_event_created
        )
        RETURNING * INTO v_dispute;
    END IF;

    IF p_status = 'lost' THEN

        IF v_funding.status <> 'credited' THEN
            UPDATE public.commercial_funding_disputes
            SET status = 'lost',
                reconciliation_status = 'pending',
                last_stripe_event_id = p_event_id,
                last_stripe_event_created = p_event_created,
                updated_at = now()
            WHERE id = v_dispute.id;

            RETURN v_dispute.id;
        END IF;

        SELECT COALESCE(SUM(amount_cents), 0)
        INTO v_refunded
        FROM public.commercial_funding_refunds
        WHERE funding_id = p_funding_id;

        SELECT COALESCE(SUM(amount_cents), 0)
        INTO v_other_losses
        FROM public.commercial_funding_disputes
        WHERE funding_id = p_funding_id
          AND id <> v_dispute.id
          AND status = 'lost'
          AND reconciliation_status = 'reconciled';

        -- Do not guess when refunds and disputes overlap.
        -- Preserve the restriction for manual reconciliation.

        IF p_amount_cents >
           v_funding.credit_cents
           - v_refunded
           - v_other_losses
        THEN
            UPDATE public.commercial_funding_disputes
            SET status = 'lost',
                reconciliation_status = 'pending',
                last_stripe_event_id = p_event_id,
                last_stripe_event_created = p_event_created,
                updated_at = now()
            WHERE id = v_dispute.id;

            RETURN v_dispute.id;
        END IF;

        SELECT *
        INTO STRICT v_wallet
        FROM public.commercial_wallets
        WHERE account_id = v_account_id
          AND wallet_type = 'business'
        FOR UPDATE;

        v_deduction := LEAST(
            v_wallet.available_cents,
            p_amount_cents
        );

        v_ledger_id :=
            public.commercial_apply_wallet_movement(
                v_wallet.id,
                v_dispute.id,
                'reversal',
                -v_deduction,
                0,
                p_amount_cents - v_deduction,
                'commercial_funding_dispute',
                v_dispute.id::text,
                NULL
            );
    END IF;

    UPDATE public.commercial_funding_disputes
    SET status = p_status,
        reconciliation_status =
            CASE
                WHEN p_status = 'open' THEN 'pending'
                ELSE 'reconciled'
            END,
        reversal_ledger_id = v_ledger_id,
        last_stripe_event_id = p_event_id,
        last_stripe_event_created = p_event_created,
        updated_at = now()
    WHERE id = v_dispute.id;

    RETURN v_dispute.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.commercial_cancel_funding(
    p_funding_id uuid,
    p_account_id uuid,
    p_user_id uuid,
    p_payment_intent_id text,
    p_amount_cents bigint,
    p_currency text,
    p_environment text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_environment text;
    v_funding public.commercial_credit_fundings%ROWTYPE;
BEGIN
    v_environment :=
        public.commercial_funding_environment();

    IF v_environment IS NULL THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    SELECT *
    INTO STRICT v_funding
    FROM public.commercial_credit_fundings
    WHERE id = p_funding_id
    FOR UPDATE;

    IF p_payment_intent_id IS NULL
       OR p_payment_intent_id !~ '^pi_[A-Za-z0-9]+$'
       OR v_funding.account_id IS DISTINCT FROM p_account_id
       OR v_funding.created_by IS DISTINCT FROM p_user_id
       OR v_funding.stripe_payment_intent_id
          IS DISTINCT FROM p_payment_intent_id
       OR v_funding.total_cents
          IS DISTINCT FROM p_amount_cents
       OR v_funding.currency
          IS DISTINCT FROM p_currency
       OR p_environment IS DISTINCT FROM v_environment
       OR v_funding.stripe_environment
          IS DISTINCT FROM p_environment
    THEN
        RAISE EXCEPTION 'FUNDING_CANCELLATION_MISMATCH';
    END IF;

    IF v_funding.credited_at IS NOT NULL
       OR v_funding.credited_ledger_id IS NOT NULL
       OR EXISTS (
           SELECT 1
           FROM public.commercial_credit_ledger
           WHERE operation_id = p_funding_id
       )
    THEN
        RAISE EXCEPTION 'CREDITED_FUNDING_CANNOT_CANCEL';
    END IF;

    IF v_funding.status = 'canceled' THEN
        RETURN v_funding.id;
    END IF;

    IF v_funding.status <> 'pending' THEN
        RAISE EXCEPTION 'INVALID_FUNDING_STATUS';
    END IF;

    UPDATE public.commercial_credit_fundings
    SET status = 'canceled',
        updated_at = now()
    WHERE id = p_funding_id;

    RETURN p_funding_id;
END;
$$;

COMMIT;
