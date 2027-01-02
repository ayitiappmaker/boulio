BEGIN;

ALTER TABLE public.commercial_store_orders
  DROP CONSTRAINT commercial_store_orders_status_check;
ALTER TABLE public.commercial_store_orders
  ADD CONSTRAINT commercial_store_orders_status_check
  CHECK (status IN ('pending','confirmed','ready','completed','cancelled'));
ALTER TABLE public.commercial_store_orders
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN ready_at timestamptz,
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancellation_reason text CHECK (cancellation_reason IS NULL OR length(btrim(cancellation_reason)) BETWEEN 1 AND 500),
  ADD COLUMN inventory_restored_at timestamptz;
CREATE INDEX commercial_store_orders_status_idx ON public.commercial_store_orders(store_id,status,created_at DESC,id DESC);

CREATE TABLE public.commercial_store_order_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.commercial_store_orders(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  previous_status text NOT NULL CHECK (previous_status IN ('pending','confirmed','ready')),
  new_status text NOT NULL CHECK (new_status IN ('confirmed','ready','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX commercial_store_order_status_history_order_idx ON public.commercial_store_order_status_history(order_id,created_at,id);
ALTER TABLE public.commercial_store_order_status_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_store_order_status_history FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.commercial_list_store_orders(p_account_id uuid,p_status text DEFAULT NULL,p_search text DEFAULT '',p_limit integer DEFAULT 40,p_offset integer DEFAULT 0)
RETURNS TABLE(id uuid,order_reference text,customer_name text,fulfillment_method text,subtotal_cents bigint,currency text,status text,created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid;
BEGIN
  v_store_id := public.commercial_owned_store_id(p_account_id);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 OR length(coalesce(p_search,''))>200
     OR (p_status IS NOT NULL AND p_status NOT IN ('pending','confirmed','ready','completed','cancelled')) THEN
    RAISE EXCEPTION 'INVALID_ORDER_FILTER' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT o.id,o.order_reference,o.customer_name,o.fulfillment_method,o.subtotal_cents,o.currency,o.status,o.created_at
  FROM public.commercial_store_orders o WHERE o.store_id=v_store_id
    AND (p_status IS NULL OR o.status=p_status)
    AND (coalesce(btrim(p_search),'')='' OR position(lower(btrim(p_search)) in lower(o.order_reference))>0 OR position(lower(btrim(p_search)) in lower(o.customer_name))>0)
  ORDER BY o.created_at DESC,o.id DESC LIMIT p_limit OFFSET p_offset;
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_list_store_orders(uuid,text,text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_list_store_orders(uuid,text,text,integer,integer) TO authenticated;

CREATE FUNCTION public.commercial_get_store_order(p_account_id uuid,p_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid; v_order public.commercial_store_orders%ROWTYPE; v_items jsonb; v_history jsonb;
BEGIN
  v_store_id := public.commercial_owned_store_id(p_account_id);
  SELECT * INTO v_order FROM public.commercial_store_orders WHERE id=p_order_id AND store_id=v_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'STORE_ORDER_NOT_FOUND' USING ERRCODE='42501'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('product_name',i.product_name,'unit_price_cents',i.unit_price_cents,'quantity',i.quantity,'line_total_cents',i.line_total_cents) ORDER BY i.id),'[]'::jsonb)
    INTO v_items FROM public.commercial_store_order_items i WHERE i.order_id=v_order.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('actor_user_id',h.actor_user_id,'previous_status',h.previous_status,'new_status',h.new_status,'created_at',h.created_at) ORDER BY h.created_at,h.id),'[]'::jsonb)
    INTO v_history FROM public.commercial_store_order_status_history h WHERE h.order_id=v_order.id;
  RETURN jsonb_build_object(
    'id',v_order.id,'order_reference',v_order.order_reference,'customer_name',v_order.customer_name,
    'customer_phone',v_order.customer_phone,'customer_email',v_order.customer_email,
    'fulfillment_method',v_order.fulfillment_method,'delivery_address',v_order.delivery_address,
    'customer_notes',v_order.customer_notes,'subtotal_cents',v_order.subtotal_cents,'currency',v_order.currency,
    'status',v_order.status,'created_at',v_order.created_at,'confirmed_at',v_order.confirmed_at,
    'ready_at',v_order.ready_at,'completed_at',v_order.completed_at,'cancelled_at',v_order.cancelled_at,
    'cancellation_reason',v_order.cancellation_reason,'items',v_items,'history',v_history
  );
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_get_store_order(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_get_store_order(uuid,uuid) TO authenticated;

CREATE FUNCTION public.commercial_transition_store_order(p_account_id uuid,p_order_id uuid,p_new_status text,p_cancellation_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid; v_order public.commercial_store_orders%ROWTYPE; v_product_id uuid; v_now timestamptz := now(); v_reason text := nullif(btrim(p_cancellation_reason),'');
BEGIN
  v_store_id := public.commercial_owned_store_id(p_account_id);
  SELECT * INTO v_order FROM public.commercial_store_orders WHERE id=p_order_id AND store_id=v_store_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'STORE_ORDER_NOT_FOUND' USING ERRCODE='42501'; END IF;
  IF p_new_status IS NULL OR p_new_status NOT IN ('confirmed','ready','completed','cancelled') THEN
    RAISE EXCEPTION 'INVALID_ORDER_STATUS' USING ERRCODE='22023';
  END IF;
  IF v_order.status=p_new_status THEN
    RETURN jsonb_build_object('id',v_order.id,'order_reference',v_order.order_reference,'status',v_order.status);
  END IF;
  IF NOT ((v_order.status='pending' AND p_new_status='confirmed')
      OR (v_order.status='confirmed' AND p_new_status='ready')
      OR (v_order.status='ready' AND p_new_status='completed')
      OR (v_order.status IN ('pending','confirmed','ready') AND p_new_status='cancelled')) THEN
    RAISE EXCEPTION 'INVALID_ORDER_TRANSITION' USING ERRCODE='22023';
  END IF;
  IF p_new_status='cancelled' THEN
    IF v_reason IS NULL OR length(v_reason)>500 THEN RAISE EXCEPTION 'CANCELLATION_REASON_REQUIRED' USING ERRCODE='22023'; END IF;
    IF v_order.inventory_restored_at IS NOT NULL THEN RAISE EXCEPTION 'INVENTORY_ALREADY_RESTORED' USING ERRCODE='22023'; END IF;
    -- Same product UUID order as BS03 checkout. Inactive products remain eligible for restoration.
    FOR v_product_id IN SELECT p.id FROM public.commercial_store_products p
      JOIN public.commercial_store_order_items i ON i.product_id=p.id
      WHERE i.order_id=v_order.id ORDER BY p.id FOR UPDATE OF p LOOP
      UPDATE public.commercial_store_products p SET stock_quantity=p.stock_quantity+i.quantity,updated_at=v_now
      FROM public.commercial_store_order_items i WHERE i.order_id=v_order.id AND i.product_id=v_product_id AND p.id=v_product_id;
    END LOOP;
  END IF;
  UPDATE public.commercial_store_orders SET status=p_new_status,updated_at=v_now,
    confirmed_at=CASE WHEN p_new_status='confirmed' THEN v_now ELSE confirmed_at END,
    ready_at=CASE WHEN p_new_status='ready' THEN v_now ELSE ready_at END,
    completed_at=CASE WHEN p_new_status='completed' THEN v_now ELSE completed_at END,
    cancelled_at=CASE WHEN p_new_status='cancelled' THEN v_now ELSE cancelled_at END,
    cancellation_reason=CASE WHEN p_new_status='cancelled' THEN v_reason ELSE cancellation_reason END,
    inventory_restored_at=CASE WHEN p_new_status='cancelled' THEN v_now ELSE inventory_restored_at END
  WHERE id=v_order.id;
  INSERT INTO public.commercial_store_order_status_history(order_id,actor_user_id,previous_status,new_status,created_at)
  VALUES(v_order.id,auth.uid(),v_order.status,p_new_status,v_now);
  RETURN jsonb_build_object('id',v_order.id,'order_reference',v_order.order_reference,'status',p_new_status);
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_transition_store_order(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_transition_store_order(uuid,uuid,text,text) TO authenticated;
COMMIT;
