BEGIN;

CREATE UNIQUE INDEX commercial_one_unresolved_sale_per_account
ON public.commercial_transactions (account_id)
WHERE status IN ('reserved', 'processing', 'unresolved');

COMMENT ON INDEX public.commercial_one_unresolved_sale_per_account
IS 'Beta safeguard: one unresolved commercial sale per business account. Terminal transactions do not restrict new sales.';

COMMIT;
