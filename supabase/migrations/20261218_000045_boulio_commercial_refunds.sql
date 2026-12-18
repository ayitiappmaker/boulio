BEGIN;

CREATE TABLE public.commercial_funding_refunds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    funding_id uuid NOT NULL
        REFERENCES public.commercial_credit_fundings(id)
        ON DELETE RESTRICT,

    stripe_refund_id text NOT NULL
        CHECK (stripe_refund_id ~ '^re_[A-Za-z0-9]+$'),

    stripe_event_id text NOT NULL
        CHECK (btrim(stripe_event_id) <> ''),

    stripe_environment text NOT NULL
        CHECK (stripe_environment IN ('test', 'live')),

    stripe_payment_intent_id text NOT NULL,

    amount_cents bigint NOT NULL
        CHECK (amount_cents > 0),

    currency text NOT NULL
        CHECK (currency = 'USD'),

    ledger_id uuid UNIQUE
        REFERENCES public.commercial_credit_ledger(id)
        ON DELETE RESTRICT,

    created_at timestamptz NOT NULL DEFAULT now(),

    UNIQUE (stripe_environment, stripe_refund_id)
);

CREATE INDEX commercial_funding_refunds_funding_idx
    ON public.commercial_funding_refunds(funding_id);

ALTER TABLE public.commercial_funding_refunds
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commercial_funding_refunds
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.commercial_funding_refunds
TO service_role;


CREATE FUNCTION public.commercial_apply_funding_refund(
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
    v_funding public.commercial_credit_fundings%ROWTYPE;
    v_existing public.commercial_funding_refunds%ROWTYPE;
    v_wallet public.commercial_wallets%ROWTYPE;
    v_refund_id uuid;
    v_ledger_id uuid;
    v_refunded bigint;
    v_deduction bigint;
BEGIN
    IF current_database() <> 'boulio_sandbox' THEN
        RAISE EXCEPTION 'COMMERCIAL_FUNDING_NOT_ENABLED';
    END IF;

    IF p_refund_id IS NULL
       OR p_refund_id !~ '^re_[A-Za-z0-9]+$'
       OR p_event_id IS NULL
       OR btrim(p_event_id) = ''
       OR p_amount_cents IS NULL
       OR p_amount_cents <= 0
       OR p_currency IS DISTINCT FROM 'usd'
       OR p_environment IS DISTINCT FROM 'test'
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

    IF p_amount_cents >
       v_funding.credit_cents - v_refunded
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


CREATE TRIGGER commercial_funding_refunds_immutable
BEFORE UPDATE OR DELETE
ON public.commercial_funding_refunds
FOR EACH ROW
EXECUTE FUNCTION public.commercial_reject_ledger_mutation();

-- Permit the initial ledger linkage through the trusted
-- reconciliation function without allowing later changes.

DROP TRIGGER commercial_funding_refunds_immutable
ON public.commercial_funding_refunds;

CREATE FUNCTION public.commercial_protect_funding_refund()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.ledger_id IS NULL
           AND NEW.ledger_id IS NOT NULL
           AND (to_jsonb(OLD) - 'ledger_id')
               = (to_jsonb(NEW) - 'ledger_id')
        THEN
            RETURN NEW;
        END IF;
    END IF;

    RAISE EXCEPTION 'COMMERCIAL_REFUND_IMMUTABLE';
END;
$$;

CREATE TRIGGER commercial_funding_refunds_immutable
BEFORE UPDATE OR DELETE
ON public.commercial_funding_refunds
FOR EACH ROW
EXECUTE FUNCTION public.commercial_protect_funding_refund();

REVOKE ALL ON FUNCTION
    public.commercial_protect_funding_refund(),
    public.commercial_apply_funding_refund(
        uuid, text, text, text, bigint, text, text
    )
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_apply_funding_refund(
        uuid, text, text, text, bigint, text, text
    )
TO service_role;

COMMIT;
