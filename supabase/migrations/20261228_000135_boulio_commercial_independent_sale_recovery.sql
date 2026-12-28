BEGIN;

CREATE UNIQUE INDEX commercial_one_pending_purchase_per_wallet
ON public.commercial_transactions (
    wallet_id,
    recipient_phone,
    product_id
)
WHERE status IN ('reserved', 'processing', 'unresolved');

COMMENT ON INDEX public.commercial_one_pending_purchase_per_wallet
IS 'Prevents duplicate outstanding purchases while allowing independent sales from the same wallet.';

DROP INDEX public.commercial_one_unresolved_sale_per_account;

COMMIT;
