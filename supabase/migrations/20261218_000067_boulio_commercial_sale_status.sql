BEGIN;

CREATE FUNCTION public.commercial_get_sale_status(
    p_account_id uuid,
    p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_sale public.commercial_transactions%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL
       OR public.commercial_has_access(
           p_account_id, true
       ) IS NOT TRUE
    THEN
        RAISE EXCEPTION 'COMMERCIAL_SALE_ACCESS_DENIED';
    END IF;

    IF p_request_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_SALE_REQUEST';
    END IF;

    SELECT *
    INTO v_sale
    FROM public.commercial_transactions
    WHERE account_id = p_account_id
      AND request_id = p_request_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'transaction_id', v_sale.id,
        'account_id', v_sale.account_id,
        'request_id', v_sale.request_id,
        'product_id', v_sale.product_id,
        'product_name', v_sale.product_name,
        'carrier', v_sale.carrier,
        'product_type', v_sale.product_type,
        'recipient_benefits', v_sale.recipient_benefits,
        'purchase_cents', v_sale.purchase_cents,
        'selling_cents', v_sale.selling_cents,
        'status', v_sale.status,
        'reconciliation_required',
            v_sale.status NOT IN ('completed', 'failed'),
        'created_at', v_sale.created_at
    );
END;
$$;

REVOKE ALL ON FUNCTION
    public.commercial_get_sale_status(uuid, uuid)
FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_sale_status(uuid, uuid)
TO authenticated;

COMMIT;
