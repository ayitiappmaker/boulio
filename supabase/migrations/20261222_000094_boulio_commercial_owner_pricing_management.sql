BEGIN;

CREATE TABLE public.commercial_owner_pricing_audit (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL
        REFERENCES public.commercial_accounts(id),
    actor_user_id uuid NOT NULL,
    pricing_rule_id uuid NOT NULL
        REFERENCES public.commercial_account_pricing_rules(id),
    action text NOT NULL
        CHECK (action IN ('markup_set', 'override_removed')),
    previous_rule jsonb,
    current_rule jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.commercial_owner_pricing_audit
    ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commercial_owner_pricing_audit
    FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT ON TABLE public.commercial_owner_pricing_audit
    TO service_role;

CREATE INDEX commercial_owner_pricing_audit_account_idx
    ON public.commercial_owner_pricing_audit (
        account_id, created_at DESC
    );


CREATE FUNCTION public.commercial_set_owner_markup(
    p_account_id uuid,
    p_product_id uuid,
    p_markup numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_environment text;
    v_rule_id uuid;
    v_result jsonb;
    v_previous jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF NOT public.commercial_has_access(
        p_account_id, true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_markup IS NULL
        OR p_markup::text IN (
            'NaN', 'Infinity', '-Infinity'
        )
        OR p_markup < 0
        OR p_markup > 99999999.9999
        OR p_markup <> round(p_markup, 4)
    THEN
        RAISE EXCEPTION 'INVALID_MARKUP';
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        v_environment := 'production';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
      AND account_type IN ('retailer', 'operator')
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF NOT public.commercial_has_access(
        p_account_id, true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_product_id IS NOT NULL THEN
        PERFORM 1
        FROM public.commercial_supplier_products
        WHERE id = p_product_id
          AND supplier_environment = v_environment
          AND country_code = 'HTI';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'INVALID_SUPPLIER_PRODUCT';
        END IF;
    END IF;

    SELECT r.id, to_jsonb(r)
    INTO v_rule_id, v_previous
    FROM public.commercial_account_pricing_rules r
    WHERE account_id = p_account_id
      AND supplier_environment = v_environment
      AND pricing_scope = 'customer_sale'
      AND supplier_product_id
          IS NOT DISTINCT FROM p_product_id
      AND active
    FOR UPDATE;

    IF v_rule_id IS NULL THEN
        INSERT INTO public.commercial_account_pricing_rules (
            account_id,
            supplier_environment,
            supplier_product_id,
            pricing_scope,
            pricing_method,
            pricing_value,
            active
        )
        VALUES (
            p_account_id,
            v_environment,
            p_product_id,
            'customer_sale',
            'percentage_markup',
            p_markup,
            true
        )
        RETURNING id INTO v_rule_id;
    ELSE
        UPDATE public.commercial_account_pricing_rules
        SET pricing_method = 'percentage_markup',
            pricing_value = p_markup,
            updated_at = now()
        WHERE id = v_rule_id;
    END IF;

    SELECT jsonb_build_object(
        'id', r.id,
        'account_id', r.account_id,
        'supplier_environment', r.supplier_environment,
        'supplier_product_id', r.supplier_product_id,
        'pricing_scope', r.pricing_scope,
        'pricing_method', r.pricing_method,
        'pricing_value', r.pricing_value,
        'active', r.active
    )
    INTO v_result
    FROM public.commercial_account_pricing_rules r
    WHERE r.id = v_rule_id;

    INSERT INTO public.commercial_owner_pricing_audit (
        account_id,
        actor_user_id,
        pricing_rule_id,
        action,
        previous_rule,
        current_rule
    )
    VALUES (
        p_account_id,
        auth.uid(),
        v_rule_id,
        'markup_set',
        v_previous,
        v_result
    );

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_set_owner_markup(uuid, uuid, numeric)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_set_owner_markup(uuid, uuid, numeric)
TO authenticated;


CREATE FUNCTION public.commercial_remove_owner_override(
    p_account_id uuid,
    p_product_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_environment text;
    v_rule_id uuid;
    v_previous jsonb;
    v_current jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF NOT public.commercial_has_access(
        p_account_id, true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF p_product_id IS NULL THEN
        RAISE EXCEPTION 'PRODUCT_OVERRIDE_REQUIRED';
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        v_environment := 'production';
    END IF;

    PERFORM 1
    FROM public.commercial_accounts
    WHERE id = p_account_id
      AND status = 'active'
      AND account_type IN ('retailer', 'operator')
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF NOT public.commercial_has_access(
        p_account_id, true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    PERFORM 1
    FROM public.commercial_supplier_products
    WHERE id = p_product_id
      AND supplier_environment = v_environment
      AND country_code = 'HTI';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'INVALID_SUPPLIER_PRODUCT';
    END IF;

    SELECT r.id, to_jsonb(r)
    INTO v_rule_id, v_previous
    FROM public.commercial_account_pricing_rules r
    WHERE account_id = p_account_id
      AND supplier_environment = v_environment
      AND pricing_scope = 'customer_sale'
      AND supplier_product_id = p_product_id
      AND active
    FOR UPDATE;

    IF v_rule_id IS NULL THEN
        RETURN jsonb_build_object('changed', false);
    END IF;

    PERFORM 1
    FROM public.commercial_account_pricing_rules
    WHERE account_id = p_account_id
      AND supplier_environment = v_environment
      AND pricing_scope = 'customer_sale'
      AND supplier_product_id IS NULL
      AND active;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'DEFAULT_PRICING_REQUIRED';
    END IF;

    UPDATE public.commercial_account_pricing_rules
    SET active = false,
        updated_at = now()
    WHERE id = v_rule_id;

    SELECT to_jsonb(r)
    INTO v_current
    FROM public.commercial_account_pricing_rules r
    WHERE id = v_rule_id;

    INSERT INTO public.commercial_owner_pricing_audit (
        account_id,
        actor_user_id,
        pricing_rule_id,
        action,
        previous_rule,
        current_rule
    )
    VALUES (
        p_account_id,
        auth.uid(),
        v_rule_id,
        'override_removed',
        v_previous,
        v_current
    );

    RETURN jsonb_build_object(
        'changed', true,
        'rule', v_current
    );
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_remove_owner_override(uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_remove_owner_override(uuid, uuid)
TO authenticated;


CREATE FUNCTION public.commercial_get_owner_pricing(
    p_account_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_environment text;
    v_product record;
    v_purchase numeric;
    v_selling numeric;
    v_products jsonb := '[]'::jsonb;
    v_rules jsonb;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
    END IF;

    IF NOT public.commercial_has_access(
        p_account_id, true
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACCESS_DENIED';
    END IF;

    IF pg_catalog.current_database() = 'boulio_sandbox' THEN
        v_environment := 'preproduction';
    ELSE
        v_environment := 'production';
    END IF;

    SELECT COALESCE(
        jsonb_agg(jsonb_build_object(
            'id', r.id,
            'supplier_product_id', r.supplier_product_id,
            'pricing_method', r.pricing_method,
            'pricing_value', r.pricing_value
        )),
        '[]'::jsonb
    )
    INTO v_rules
    FROM public.commercial_account_pricing_rules r
    WHERE r.account_id = p_account_id
      AND r.supplier_environment = v_environment
      AND r.pricing_scope = 'customer_sale'
      AND r.active;

    FOR v_product IN
        SELECT
            id,
            carrier,
            product_type,
            product_name
        FROM public.commercial_supplier_products
        WHERE supplier_environment = v_environment
          AND country_code = 'HTI'
          AND active
          AND (
              v_environment = 'preproduction'
              OR verified_at IS NOT NULL
          )
        ORDER BY carrier, product_name, id
    LOOP
        v_purchase := NULL;
        v_selling := NULL;

        BEGIN
            v_purchase :=
                public.commercial_calculate_wholesale_price(
                    v_product.id,
                    v_environment
                );
        EXCEPTION WHEN raise_exception THEN
            IF SQLERRM NOT IN (
                'WHOLESALE_PRICING_UNAVAILABLE',
                'INVALID_WHOLESALE_PRICE'
            ) THEN
                RAISE;
            END IF;
        END;

        IF v_purchase IS NOT NULL THEN
            BEGIN
                v_selling :=
                    public.commercial_calculate_account_price(
                        p_account_id,
                        v_product.id,
                        v_environment,
                        'customer_sale'
                    );
            EXCEPTION WHEN raise_exception THEN
                IF SQLERRM NOT IN (
                    'ACCOUNT_PRICING_UNAVAILABLE',
                    'INVALID_ACCOUNT_SELLING_PRICE'
                ) THEN
                    RAISE;
                END IF;
            END;
        END IF;

        v_products := v_products || jsonb_build_array(
            jsonb_build_object(
                'product_id', v_product.id,
                'carrier', v_product.carrier,
                'product_type', v_product.product_type,
                'product_name', v_product.product_name,
                'purchase_price_usd', v_purchase,
                'selling_price_usd', v_selling,
                'gross_profit_usd',
                    v_selling - v_purchase
            )
        );
    END LOOP;

    RETURN jsonb_build_object(
        'account_id', p_account_id,
        'supplier_environment', v_environment,
        'currency', 'USD',
        'rules', v_rules,
        'products', v_products
    );
END;
$function$;

REVOKE ALL ON FUNCTION
    public.commercial_get_owner_pricing(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.commercial_get_owner_pricing(uuid)
TO authenticated;

COMMIT;
