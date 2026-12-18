BEGIN;

CREATE FUNCTION public.commercial_protect_transaction()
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

CREATE TRIGGER commercial_transaction_protection
BEFORE UPDATE
ON public.commercial_transactions
FOR EACH ROW
EXECUTE FUNCTION public.commercial_protect_transaction();

REVOKE ALL ON FUNCTION
    public.commercial_protect_transaction()
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.commercial_protect_transaction()
IS 'Protects commercial transaction snapshots, supplier
identifiers, settlement references and lifecycle transitions.';

COMMIT;
