BEGIN;

LOCK TABLE public.commercial_refund_executions
IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.commercial_refund_executions
    ) THEN
        RAISE EXCEPTION 'REFUND_EXECUTION_TABLE_NOT_EMPTY';
    END IF;
END;
$$;

ALTER TABLE public.commercial_refund_executions
ADD COLUMN execution_id uuid NOT NULL
DEFAULT gen_random_uuid();

ALTER TABLE public.commercial_refund_executions
DROP CONSTRAINT commercial_refund_executions_pkey;

ALTER TABLE public.commercial_refund_executions
ADD PRIMARY KEY (execution_id);

DO $$
DECLARE
    v_constraint text;
BEGIN
    SELECT conname
    INTO STRICT v_constraint
    FROM pg_constraint
    WHERE conrelid =
        'public.commercial_refund_executions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid)
          LIKE '%boulio-commercial-refund-%';

    EXECUTE format(
        'ALTER TABLE public.commercial_refund_executions DROP CONSTRAINT %I',
        v_constraint
    );
END;
$$;

ALTER TABLE public.commercial_refund_executions
ADD CONSTRAINT commercial_refund_execution_idempotency
CHECK (
    idempotency_key =
        'boulio-commercial-refund-' || execution_id::text
);

CREATE INDEX commercial_refund_executions_request_idx
ON public.commercial_refund_executions(request_id);

COMMIT;
