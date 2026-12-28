BEGIN;

ALTER TABLE public.commercial_transactions
    ADD COLUMN receipt_currency text,
    ADD COLUMN receipt_exchange_rate numeric,
    ADD COLUMN receipt_selling_amount numeric(20,2),
    ADD COLUMN receipt_fx_source text;

ALTER TABLE public.commercial_transactions
    ADD CONSTRAINT commercial_receipt_snapshot_valid CHECK (
        (
            receipt_currency IS NULL
            AND receipt_exchange_rate IS NULL
            AND receipt_selling_amount IS NULL
            AND receipt_fx_source IS NULL
        )
        OR (
            receipt_currency IS NOT NULL
            AND receipt_exchange_rate IS NOT NULL
            AND receipt_exchange_rate > 0
            AND receipt_selling_amount IS NOT NULL
            AND receipt_selling_amount = round(
                selling_cents::numeric / 100 * receipt_exchange_rate, 2
            )
            AND receipt_fx_source IS NOT NULL
            AND receipt_fx_source IN (
                'identity',
                'agent_override',
                'operator_default',
                'usd_fallback'
            )
        )
    );

CREATE FUNCTION public.commercial_capture_receipt_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_agent_id uuid;
    v_fx jsonb;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF ROW(
            NEW.receipt_currency,
            NEW.receipt_exchange_rate,
            NEW.receipt_selling_amount,
            NEW.receipt_fx_source
        ) IS DISTINCT FROM ROW(
            OLD.receipt_currency,
            OLD.receipt_exchange_rate,
            OLD.receipt_selling_amount,
            OLD.receipt_fx_source
        ) THEN
            RAISE EXCEPTION 'COMMERCIAL_RECEIPT_SNAPSHOT_IMMUTABLE';
        END IF;

        RETURN NEW;
    END IF;

    SELECT agent_id
    INTO v_agent_id
    FROM public.commercial_wallets
    WHERE id = NEW.wallet_id
        AND account_id = NEW.account_id;

    NEW.receipt_currency := 'USD';
    NEW.receipt_exchange_rate := 1;
    NEW.receipt_fx_source := 'identity';

    IF v_agent_id IS NOT NULL THEN
        IF NEW.created_by = auth.uid() THEN
            BEGIN
                v_fx := public.commercial_get_effective_exchange_rate(
                    NEW.account_id,
                    v_agent_id
                );
            EXCEPTION
                WHEN insufficient_privilege THEN
                    v_fx := NULL;
            END;
        END IF;

        IF v_fx IS NOT NULL
            AND v_fx->>'rate' IS NOT NULL
        THEN
            NEW.receipt_currency := v_fx->>'currency';
            NEW.receipt_exchange_rate := (v_fx->>'rate')::numeric;
            NEW.receipt_fx_source := v_fx->>'source';
        ELSE
            NEW.receipt_fx_source := 'usd_fallback';
        END IF;
    END IF;

    NEW.receipt_selling_amount := round(
        NEW.selling_cents::numeric / 100
        * NEW.receipt_exchange_rate,
        2
    );

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_capture_receipt_snapshot()
FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER commercial_receipt_snapshot_guard
BEFORE INSERT OR UPDATE
ON public.commercial_transactions
FOR EACH ROW
EXECUTE FUNCTION public.commercial_capture_receipt_snapshot();

COMMIT;
