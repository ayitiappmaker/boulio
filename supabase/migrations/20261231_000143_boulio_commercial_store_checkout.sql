BEGIN;

CREATE TABLE public.commercial_store_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.commercial_stores(id) ON DELETE RESTRICT,
  order_reference text NOT NULL UNIQUE,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  customer_name text NOT NULL CHECK (length(btrim(customer_name)) BETWEEN 1 AND 120),
  customer_phone text NOT NULL CHECK (customer_phone ~ '^[+0-9][0-9 ()-]{6,29}$'),
  customer_email text CHECK (customer_email IS NULL OR (length(customer_email) <= 254 AND customer_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  fulfillment_method text NOT NULL CHECK (fulfillment_method IN ('pickup','delivery')),
  delivery_address text CHECK ((fulfillment_method='pickup' AND delivery_address IS NULL) OR (fulfillment_method='delivery' AND length(btrim(delivery_address)) BETWEEN 1 AND 500)),
  customer_notes text CHECK (customer_notes IS NULL OR length(customer_notes) <= 1000),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  subtotal_cents bigint NOT NULL CHECK (subtotal_cents > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled')),
  confirmation jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(store_id,idempotency_key)
);
CREATE INDEX commercial_store_orders_store_created_idx ON public.commercial_store_orders(store_id,created_at DESC,id DESC);
CREATE INDEX commercial_store_orders_phone_recent_idx ON public.commercial_store_orders(store_id,customer_phone,created_at DESC);

CREATE TABLE public.commercial_store_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.commercial_store_orders(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.commercial_store_products(id) ON DELETE RESTRICT,
  product_name text NOT NULL CHECK (length(btrim(product_name)) BETWEEN 1 AND 200),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents > 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  line_total_cents bigint NOT NULL CHECK (line_total_cents = unit_price_cents::bigint * quantity),
  UNIQUE(order_id,product_id)
);
CREATE INDEX commercial_store_order_items_product_idx ON public.commercial_store_order_items(product_id);
ALTER TABLE public.commercial_store_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_store_order_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_store_orders,public.commercial_store_order_items FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.commercial_create_store_order(
  p_store_slug text,p_items jsonb,p_customer_name text,p_customer_phone text,p_customer_email text,
  p_fulfillment_method text,p_delivery_address text,p_customer_notes text,p_idempotency_key uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_store public.commercial_stores%ROWTYPE;
  v_currency text;
  v_order_id uuid := gen_random_uuid();
  v_reference text := 'BS-' || upper(replace(v_order_id::text,'-',''));
  v_name text := btrim(p_customer_name);
  v_phone text := btrim(p_customer_phone);
  v_email text := nullif(lower(btrim(p_customer_email)),'');
  v_address text := nullif(btrim(p_delivery_address),'');
  v_notes text := nullif(btrim(p_customer_notes),'');
  v_entry jsonb;
  v_items jsonb := '[]'::jsonb;
  v_sorted jsonb;
  v_ids uuid[] := '{}'::uuid[];
  v_id uuid;
  v_qty integer;
  v_expected integer;
  v_total_qty integer := 0;
  v_product public.commercial_store_products%ROWTYPE;
  v_subtotal bigint := 0;
  v_confirmation_items jsonb := '[]'::jsonb;
  v_hash text;
  v_existing public.commercial_store_orders%ROWTYPE;
BEGIN
  IF p_store_slug IS NULL OR length(p_store_slug) > 63 OR p_idempotency_key IS NULL
     OR p_items IS NULL OR jsonb_typeof(p_items) <> 'array'
     OR octet_length(p_items::text) > 12000 OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'INVALID_ORDER_PAYLOAD' USING ERRCODE='22023';
  END IF;
  IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 120
     OR v_phone IS NULL OR v_phone !~ '^[+0-9][0-9 ()-]{6,29}$'
     OR (v_email IS NOT NULL AND (length(v_email)>254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))
     OR p_fulfillment_method IS NULL OR p_fulfillment_method NOT IN ('pickup','delivery')
     OR (p_fulfillment_method='delivery' AND (v_address IS NULL OR length(v_address)>500))
     OR (p_fulfillment_method='pickup' AND v_address IS NOT NULL)
     OR length(coalesce(v_notes,''))>1000 THEN
    RAISE EXCEPTION 'INVALID_CUSTOMER_DETAILS' USING ERRCODE='22023';
  END IF;
  SELECT s.* INTO v_store
  FROM public.commercial_stores s JOIN public.commercial_accounts a ON a.id=s.account_id
  WHERE s.slug=p_store_slug AND s.is_active AND a.status='active' AND a.account_type='operator'
  FOR SHARE OF s,a;
  IF NOT FOUND THEN RAISE EXCEPTION 'STORE_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  SELECT currency INTO v_currency FROM public.commercial_accounts WHERE id=v_store.account_id;
  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(v_entry)<>'object' OR (v_entry->>'product_id') IS NULL
       OR (v_entry->>'quantity') !~ '^[0-9]+$' OR (v_entry->>'expected_price_cents') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'INVALID_ORDER_ITEM' USING ERRCODE='22023';
    END IF;
    BEGIN
      v_id := (v_entry->>'product_id')::uuid;
      v_qty := (v_entry->>'quantity')::integer;
      v_expected := (v_entry->>'expected_price_cents')::integer;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'INVALID_ORDER_ITEM' USING ERRCODE='22023';
    END;
    IF v_qty NOT BETWEEN 1 AND 20 OR v_expected < 1 OR v_id=ANY(v_ids) THEN
      RAISE EXCEPTION 'INVALID_ORDER_ITEM' USING ERRCODE='22023';
    END IF;
    v_ids := array_append(v_ids,v_id);
    v_total_qty := v_total_qty+v_qty;
    v_items := v_items || jsonb_build_array(jsonb_build_object('product_id',v_id,'quantity',v_qty,'expected_price_cents',v_expected));
  END LOOP;
  IF v_total_qty > 200 THEN RAISE EXCEPTION 'ORDER_QUANTITY_LIMIT' USING ERRCODE='22023'; END IF;
  SELECT jsonb_agg(value ORDER BY value->>'product_id') INTO v_sorted FROM jsonb_array_elements(v_items);
  v_hash := encode(sha256(convert_to(jsonb_build_object(
    'items',v_sorted,'name',v_name,'phone',v_phone,'email',v_email,
    'method',p_fulfillment_method,'address',v_address,'notes',v_notes
  )::text,'UTF8')),'hex');
  -- Serialize requests per store, including different keys, for pilot rate limits.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_store.id::text,143));
  SELECT * INTO v_existing FROM public.commercial_store_orders
  WHERE store_id=v_store.id AND idempotency_key=p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_hash <> v_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT' USING ERRCODE='22023';
    END IF;
    RETURN v_existing.confirmation;
  END IF;
  IF (SELECT count(*) FROM public.commercial_store_orders WHERE store_id=v_store.id AND customer_phone=v_phone AND created_at>now()-interval '10 minutes') >= 5
     OR (SELECT count(*) FROM public.commercial_store_orders WHERE store_id=v_store.id AND created_at>now()-interval '1 minute') >= 100 THEN
    RAISE EXCEPTION 'ORDER_RATE_LIMIT' USING ERRCODE='22023';
  END IF;
  -- UUID order is deterministic across requests; each product is locked before validation.
  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_sorted) LOOP
    v_id := (v_entry->>'product_id')::uuid;
    v_qty := (v_entry->>'quantity')::integer;
    v_expected := (v_entry->>'expected_price_cents')::integer;
    SELECT * INTO v_product FROM public.commercial_store_products WHERE id=v_id AND store_id=v_store.id FOR UPDATE;
    IF NOT FOUND OR v_product.store_id<>v_store.id OR NOT v_product.is_active THEN
      RAISE EXCEPTION 'PRODUCT_UNAVAILABLE' USING ERRCODE='22023';
    END IF;
    IF v_product.currency<>v_currency THEN RAISE EXCEPTION 'PRODUCT_CURRENCY_MISMATCH' USING ERRCODE='22023'; END IF;
    IF v_product.price_cents<>v_expected THEN RAISE EXCEPTION 'STORE_PRICE_CHANGED' USING ERRCODE='22023'; END IF;
    IF v_product.stock_quantity<v_qty THEN RAISE EXCEPTION 'INSUFFICIENT_INVENTORY' USING ERRCODE='22023'; END IF;
    v_subtotal := v_subtotal + v_product.price_cents::bigint*v_qty;
    v_confirmation_items := v_confirmation_items || jsonb_build_array(jsonb_build_object(
      'name',v_product.name,'unit_price_cents',v_product.price_cents,'quantity',v_qty,
      'line_total_cents',v_product.price_cents::bigint*v_qty
    ));
  END LOOP;
  INSERT INTO public.commercial_store_orders(
    id,store_id,order_reference,idempotency_key,request_hash,customer_name,customer_phone,
    customer_email,fulfillment_method,delivery_address,customer_notes,currency,subtotal_cents,confirmation
  ) VALUES (
    v_order_id,v_store.id,v_reference,p_idempotency_key,v_hash,v_name,v_phone,v_email,
    p_fulfillment_method,v_address,v_notes,v_currency,v_subtotal,
    jsonb_build_object('order_reference',v_reference,'store_name',v_store.display_name,'subtotal_cents',v_subtotal,
      'currency',v_currency,'fulfillment_method',p_fulfillment_method,'status','pending','items',v_confirmation_items)
  );
  FOR v_entry IN SELECT value FROM jsonb_array_elements(v_sorted) LOOP
    v_id := (v_entry->>'product_id')::uuid;
    v_qty := (v_entry->>'quantity')::integer;
    SELECT * INTO v_product FROM public.commercial_store_products WHERE id=v_id;
    INSERT INTO public.commercial_store_order_items(order_id,product_id,product_name,unit_price_cents,quantity,line_total_cents)
    VALUES(v_order_id,v_id,v_product.name,v_product.price_cents,v_qty,v_product.price_cents::bigint*v_qty);
    UPDATE public.commercial_store_products SET stock_quantity=stock_quantity-v_qty,updated_at=now() WHERE id=v_id;
  END LOOP;
  RETURN (SELECT confirmation FROM public.commercial_store_orders WHERE id=v_order_id);
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_create_store_order(text,jsonb,text,text,text,text,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_create_store_order(text,jsonb,text,text,text,text,text,text,uuid) TO anon,authenticated;
COMMIT;
