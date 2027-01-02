BEGIN;

CREATE TABLE public.commercial_store_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES public.commercial_stores(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 100),
  price_cents integer NOT NULL CHECK (price_cents > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  image_url text CHECK (image_url IS NULL OR (length(image_url) <= 2048 AND image_url ~ '^https://[^[:space:]]+$')),
  stock_quantity integer NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX commercial_store_products_store_order_idx ON public.commercial_store_products(store_id, created_at DESC, id DESC);
CREATE INDEX commercial_store_products_public_idx ON public.commercial_store_products(store_id, created_at DESC, id DESC) WHERE is_active AND stock_quantity > 0;
ALTER TABLE public.commercial_store_products ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_store_products FROM PUBLIC, anon, authenticated;

-- The stored currency is always the account currency, including privileged writes.
CREATE FUNCTION public.commercial_store_product_currency_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_currency text;
BEGIN
  SELECT a.currency INTO v_currency FROM public.commercial_stores s
  JOIN public.commercial_accounts a ON a.id = s.account_id WHERE s.id = NEW.store_id;
  IF v_currency IS NULL OR NEW.currency IS DISTINCT FROM v_currency THEN
    RAISE EXCEPTION 'STORE_PRODUCT_CURRENCY_MISMATCH' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER commercial_store_product_currency_guard
BEFORE INSERT OR UPDATE OF store_id, currency ON public.commercial_store_products
FOR EACH ROW EXECUTE FUNCTION public.commercial_store_product_currency_guard();
REVOKE ALL ON FUNCTION public.commercial_store_product_currency_guard() FROM PUBLIC, anon, authenticated;

-- Resolve ownership within the database; clients never choose a store ID.
CREATE FUNCTION public.commercial_owned_store_id(p_account_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid;
BEGIN
  IF auth.uid() IS NULL OR public.commercial_has_access(p_account_id, true) IS NOT TRUE THEN
    RAISE EXCEPTION 'COMMERCIAL_OPERATOR_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT s.id INTO v_store_id FROM public.commercial_stores s
  JOIN public.commercial_accounts a ON a.id = s.account_id
  WHERE s.account_id = p_account_id AND a.account_type = 'operator' AND a.status = 'active';
  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'STORE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  RETURN v_store_id;
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_owned_store_id(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.commercial_list_store_products(p_account_id uuid, p_search text DEFAULT '', p_limit integer DEFAULT 40, p_offset integer DEFAULT 0)
RETURNS SETOF public.commercial_store_products LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid;
BEGIN
  v_store_id := public.commercial_owned_store_id(p_account_id);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 OR length(coalesce(p_search,'')) > 200 THEN
    RAISE EXCEPTION 'INVALID_PRODUCT_PAGE' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY SELECT p.* FROM public.commercial_store_products p
  WHERE p.store_id = v_store_id AND (coalesce(btrim(p_search),'') = '' OR position(lower(btrim(p_search)) in lower(p.name)) > 0)
  ORDER BY p.created_at DESC, p.id DESC LIMIT p_limit OFFSET p_offset;
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_list_store_products(uuid,text,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_list_store_products(uuid,text,integer,integer) TO authenticated;

CREATE FUNCTION public.commercial_create_store_product(p_account_id uuid,p_name text,p_description text,p_category text,p_price_cents integer,p_image_url text,p_stock_quantity integer,p_is_active boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid; v_currency text; v_id uuid;
BEGIN
  v_store_id := public.commercial_owned_store_id(p_account_id);
  SELECT a.currency INTO v_currency FROM public.commercial_stores s JOIN public.commercial_accounts a ON a.id=s.account_id WHERE s.id=v_store_id;
  INSERT INTO public.commercial_store_products(store_id,name,description,category,price_cents,currency,image_url,stock_quantity,is_active)
  VALUES(v_store_id,btrim(p_name),coalesce(btrim(p_description),''),btrim(p_category),p_price_cents,v_currency,nullif(btrim(p_image_url),''),p_stock_quantity,coalesce(p_is_active,false))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_create_store_product(uuid,text,text,text,integer,text,integer,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_create_store_product(uuid,text,text,text,integer,text,integer,boolean) TO authenticated;

CREATE FUNCTION public.commercial_update_store_product(p_account_id uuid,p_product_id uuid,p_name text,p_description text,p_category text,p_price_cents integer,p_image_url text,p_stock_quantity integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid;
BEGIN
  v_store_id := public.commercial_owned_store_id(p_account_id);
  UPDATE public.commercial_store_products p SET name=btrim(p_name),description=coalesce(btrim(p_description),''),category=btrim(p_category),price_cents=p_price_cents,image_url=nullif(btrim(p_image_url),''),stock_quantity=p_stock_quantity,updated_at=now()
  WHERE p.id=p_product_id AND p.store_id=v_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'STORE_PRODUCT_NOT_FOUND' USING ERRCODE='42501'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_update_store_product(uuid,uuid,text,text,text,integer,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_update_store_product(uuid,uuid,text,text,text,integer,text,integer) TO authenticated;

CREATE FUNCTION public.commercial_set_store_product_active(p_account_id uuid,p_product_id uuid,p_is_active boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_store_id uuid;
BEGIN
  v_store_id := public.commercial_owned_store_id(p_account_id);
  IF p_is_active IS NULL THEN RAISE EXCEPTION 'INVALID_PRODUCT_STATUS' USING ERRCODE='22023'; END IF;
  UPDATE public.commercial_store_products p SET is_active=p_is_active,updated_at=now()
  WHERE p.id=p_product_id AND p.store_id=v_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'STORE_PRODUCT_NOT_FOUND' USING ERRCODE='42501'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_set_store_product_active(uuid,uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_set_store_product_active(uuid,uuid,boolean) TO authenticated;

CREATE FUNCTION public.commercial_public_store_products(p_slug text,p_limit integer DEFAULT 40,p_offset integer DEFAULT 0)
RETURNS TABLE(id uuid,name text,description text,category text,price_cents integer,currency text,image_url text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RAISE EXCEPTION 'INVALID_PRODUCT_PAGE' USING ERRCODE='22023';
  END IF;
  RETURN QUERY SELECT p.id,p.name,p.description,p.category,p.price_cents,p.currency,p.image_url
  FROM public.commercial_stores s JOIN public.commercial_accounts a ON a.id=s.account_id
  JOIN public.commercial_store_products p ON p.store_id=s.id
  WHERE s.slug=p_slug AND s.is_active AND a.account_type='operator' AND a.status='active' AND p.is_active AND p.stock_quantity>0
  ORDER BY p.created_at DESC,p.id DESC LIMIT p_limit OFFSET p_offset;
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_public_store_products(text,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_public_store_products(text,integer,integer) TO anon, authenticated;
COMMIT;
