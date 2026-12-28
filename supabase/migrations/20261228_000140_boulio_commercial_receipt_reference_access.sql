BEGIN;

DROP FUNCTION public.commercial_transaction_history(uuid, integer, timestamptz, uuid);

CREATE OR REPLACE FUNCTION public.commercial_transaction_history(
  p_account_id uuid,
  p_page_size integer DEFAULT 20,
  p_before_created_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
)
RETURNS TABLE (
  transaction_id uuid,
    transaction_reference bigint,
  created_at timestamptz,
  carrier text,
  product_name text,
  recipient_phone_masked text,
  selling_cents bigint,
  status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_owner boolean;
  v_agent_wallet_id uuid;
BEGIN
  IF p_account_id IS NULL
     OR NOT public.commercial_has_access(p_account_id, false) THEN
    RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED' USING ERRCODE = '42501';
  END IF;

  SELECT m.role = 'owner' INTO v_is_owner
  FROM public.commercial_memberships m
  WHERE m.account_id = p_account_id
    AND m.user_id = auth.uid()
    AND m.status = 'active';

  IF v_is_owner IS NOT TRUE THEN
    v_agent_wallet_id :=
      public.commercial_resolve_agent_wallet(p_account_id);
  END IF;

  IF p_page_size IS NULL OR p_page_size < 1 OR p_page_size > 50
     OR (p_before_created_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'INVALID_HISTORY_PAGE' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    t.id,
        t.transaction_reference,
    t.created_at,
    t.carrier,
    t.product_name,
    left(t.recipient_phone, 4) || '******' || right(t.recipient_phone, 2),
    t.selling_cents,
    t.status
  FROM public.commercial_transactions t
  WHERE t.account_id = p_account_id
    AND (
      v_is_owner
      OR t.wallet_id = v_agent_wallet_id
    )
    AND (
      p_before_created_at IS NULL
      OR (t.created_at, t.id) < (p_before_created_at, p_before_id)
    )
  ORDER BY t.created_at DESC, t.id DESC
  LIMIT p_page_size + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.commercial_transaction_history(uuid, integer, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.commercial_transaction_history(uuid, integer, timestamptz, uuid) TO authenticated;



CREATE OR REPLACE FUNCTION public.commercial_get_receipt(
    p_account_id uuid,
    p_transaction_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_is_owner boolean;
    v_wallet_id uuid;
    v_receipt jsonb;
BEGIN
    IF auth.uid() IS NULL
        OR NOT public.commercial_has_access(p_account_id, false)
    THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED'
            USING ERRCODE = '42501';
    END IF;

    SELECT role = 'owner'
    INTO v_is_owner
    FROM public.commercial_memberships
    WHERE account_id = p_account_id
        AND user_id = auth.uid()
        AND status = 'active';

    IF v_is_owner IS NOT TRUE THEN
        v_wallet_id :=
            public.commercial_resolve_agent_wallet(p_account_id);
    END IF;

    SELECT jsonb_build_object(
        'transaction_id', t.id,
        'transaction_reference', t.transaction_reference,
        'business_name', a.business_name,
        'completed_at', t.completed_at,
        'product_name', t.product_name,
        'carrier', t.carrier,
        'recipient_phone', t.recipient_phone,
        'recipient_benefits', t.recipient_benefits,
        'selling_cents', t.selling_cents,
        'currency', COALESCE(t.receipt_currency, 'USD'),
        'selling_amount', COALESCE(
            t.receipt_selling_amount,
            t.selling_cents::numeric / 100
        ),
        'exchange_rate', t.receipt_exchange_rate,
        'status', t.status
    )
    INTO v_receipt
    FROM public.commercial_transactions t
    JOIN public.commercial_accounts a
        ON a.id = t.account_id
    WHERE t.id = p_transaction_id
        AND t.account_id = p_account_id
        AND t.status = 'completed'
        AND (
            v_is_owner IS TRUE
            OR t.wallet_id = v_wallet_id
        );

    IF v_receipt IS NULL THEN
        RAISE EXCEPTION 'COMMERCIAL_RECEIPT_UNAVAILABLE';
    END IF;

    RETURN v_receipt;
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_receipt(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_receipt(uuid, uuid)
TO authenticated;


COMMIT;
