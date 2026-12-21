BEGIN;

CREATE FUNCTION public.commercial_transaction_history(
  p_account_id uuid,
  p_page_size integer DEFAULT 20,
  p_before_created_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
)
RETURNS TABLE (
  transaction_id uuid,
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

  IF p_page_size IS NULL OR p_page_size < 1 OR p_page_size > 50
     OR (p_before_created_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'INVALID_HISTORY_PAGE' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    t.id,
    t.created_at,
    t.carrier,
    t.product_name,
    left(t.recipient_phone, 4) || '******' || right(t.recipient_phone, 2),
    t.selling_cents,
    t.status
  FROM public.commercial_transactions t
  WHERE t.account_id = p_account_id
    AND (v_is_owner OR t.created_by = auth.uid())
    AND (
      p_before_created_at IS NULL
      OR (t.created_at, t.id) < (p_before_created_at, p_before_id)
    )
  ORDER BY t.created_at DESC, t.id DESC
  LIMIT p_page_size + 1;
END;
$$;

REVOKE ALL ON FUNCTION public.commercial_transaction_history(
  uuid, integer, timestamptz, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.commercial_transaction_history(
  uuid, integer, timestamptz, uuid
) TO authenticated, service_role;

COMMIT;
