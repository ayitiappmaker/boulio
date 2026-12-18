BEGIN;

ALTER TABLE public.commercial_supplier_products
ADD COLUMN fulfillment_mode text
    NOT NULL DEFAULT 'unverified'
    CHECK (fulfillment_mode IN (
        'unverified',
        'fixed'
    ));

CREATE FUNCTION public.commercial_assert_fixed_product()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM public.commercial_supplier_products
        WHERE id = NEW.product_id
          AND supplier = NEW.supplier
          AND supplier_environment =
              NEW.supplier_environment
          AND supplier_product_id =
              NEW.supplier_product_id
          AND fulfillment_mode = 'fixed'
          AND active = true
        FOR SHARE
    ) THEN
        RAISE EXCEPTION
            'COMMERCIAL_PRODUCT_NOT_VERIFIED_FIXED';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE TRIGGER commercial_require_fixed_product
BEFORE INSERT ON public.commercial_transactions
FOR EACH ROW
EXECUTE FUNCTION
    public.commercial_assert_fixed_product();

REVOKE ALL ON FUNCTION
    public.commercial_assert_fixed_product()
FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON COLUMN
    public.commercial_supplier_products.fulfillment_mode
IS 'Supplier-verified fulfillment compatibility. Unverified products cannot create commercial transactions.';

COMMIT;
