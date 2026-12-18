BEGIN;

-- Ensure agent wallets belong to the correct operator.

ALTER TABLE public.commercial_agents
    ADD CONSTRAINT commercial_agents_account_id_unique
    UNIQUE (operator_account_id, id);

CREATE TABLE public.commercial_wallets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id)
        ON DELETE RESTRICT,

    agent_id uuid,

    wallet_type text NOT NULL
        CHECK (wallet_type IN ('business', 'agent')),

    currency text NOT NULL DEFAULT 'USD'
        CHECK (currency = 'USD'),

    available_cents bigint NOT NULL DEFAULT 0
        CHECK (available_cents >= 0),

    reserved_cents bigint NOT NULL DEFAULT 0
        CHECK (reserved_cents >= 0),

    deficit_cents bigint NOT NULL DEFAULT 0
        CHECK (deficit_cents >= 0),

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT commercial_wallet_owner_check
        CHECK (
            (wallet_type = 'business' AND agent_id IS NULL)
            OR
            (wallet_type = 'agent' AND agent_id IS NOT NULL)
        ),

    CONSTRAINT commercial_wallet_agent_fk
        FOREIGN KEY (account_id, agent_id)
        REFERENCES public.commercial_agents(
            operator_account_id,
            id
        )
        ON DELETE RESTRICT
);

CREATE UNIQUE INDEX commercial_business_wallet_unique
    ON public.commercial_wallets(account_id)
    WHERE wallet_type = 'business';

CREATE UNIQUE INDEX commercial_agent_wallet_unique
    ON public.commercial_wallets(agent_id)
    WHERE wallet_type = 'agent';


-- Immutable financial movement history.

CREATE TABLE public.commercial_credit_ledger (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    wallet_id uuid NOT NULL
        REFERENCES public.commercial_wallets(id)
        ON DELETE RESTRICT,

    operation_id uuid NOT NULL,

    entry_type text NOT NULL
        CHECK (entry_type IN (
            'funding',
            'reserve',
            'capture',
            'release',
            'transfer_out',
            'transfer_in',
            'reversal',
            'adjustment'
        )),

    available_delta_cents bigint NOT NULL DEFAULT 0,
    reserved_delta_cents bigint NOT NULL DEFAULT 0,
    deficit_delta_cents bigint NOT NULL DEFAULT 0,

    available_after_cents bigint NOT NULL
        CHECK (available_after_cents >= 0),

    reserved_after_cents bigint NOT NULL
        CHECK (reserved_after_cents >= 0),

    deficit_after_cents bigint NOT NULL
        CHECK (deficit_after_cents >= 0),

    reference_type text NOT NULL
        CHECK (length(trim(reference_type)) > 0),

    reference_id text NOT NULL
        CHECK (length(trim(reference_id)) > 0),

    actor_user_id uuid
        REFERENCES auth.users(id)
        ON DELETE RESTRICT,

    created_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT commercial_ledger_nonzero_movement
        CHECK (
            available_delta_cents <> 0
            OR reserved_delta_cents <> 0
            OR deficit_delta_cents <> 0
        ),

    CONSTRAINT commercial_ledger_operation_unique
        UNIQUE (wallet_id, operation_id)
);

CREATE INDEX commercial_credit_ledger_wallet_history_idx
    ON public.commercial_credit_ledger(
        wallet_id,
        created_at DESC
    );

CREATE INDEX commercial_credit_ledger_reference_idx
    ON public.commercial_credit_ledger(
        reference_type,
        reference_id
    );


-- Prevent alteration of historical ledger entries.

CREATE FUNCTION public.commercial_reject_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'COMMERCIAL_LEDGER_IMMUTABLE';
END;
$$;

CREATE TRIGGER commercial_credit_ledger_immutable
BEFORE UPDATE OR DELETE
ON public.commercial_credit_ledger
FOR EACH ROW
EXECUTE FUNCTION
    public.commercial_reject_ledger_mutation();


-- Private financial tables.
-- Future financial mutations must use controlled RPCs.

ALTER TABLE public.commercial_wallets
    ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.commercial_credit_ledger
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.commercial_wallets,
    public.commercial_credit_ledger
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE
    public.commercial_wallets,
    public.commercial_credit_ledger
TO service_role;

REVOKE ALL ON FUNCTION
    public.commercial_reject_ledger_mutation()
FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
