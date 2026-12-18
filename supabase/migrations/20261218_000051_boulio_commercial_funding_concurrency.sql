BEGIN;

CREATE UNIQUE INDEX commercial_funding_one_pending_per_account
ON public.commercial_credit_fundings (account_id)
WHERE status = 'pending';

COMMIT;
