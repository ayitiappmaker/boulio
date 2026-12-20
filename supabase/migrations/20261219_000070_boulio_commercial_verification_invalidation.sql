BEGIN;

CREATE FUNCTION public.commercial_invalidate_product_verification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF (
        OLD.supplier_environment = 'production'
        OR NEW.supplier_environment = 'production'
    ) AND ROW(
        NEW.supplier,
        NEW.supplier_environment,
        NEW.supplier_product_id,
        NEW.country_code,
        NEW.carrier,
        NEW.product_type,
        NEW.product_name,
        NEW.supplier_cost_usd,
        NEW.supplier_fee_usd,
        NEW.supplier_retail_usd,
        NEW.recipient_benefits
    ) IS DISTINCT FROM ROW(
        OLD.supplier,
        OLD.supplier_environment,
        OLD.supplier_product_id,
        OLD.country_code,
        OLD.carrier,
        OLD.product_type,
        OLD.product_name,
        OLD.supplier_cost_usd,
        OLD.supplier_fee_usd,
        OLD.supplier_retail_usd,
        OLD.recipient_benefits
    ) THEN
        NEW.verified_at := NULL;
        NEW.verification_reference := NULL;
        NEW.active := false;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER commercial_product_verification_invalidation
BEFORE UPDATE ON public.commercial_supplier_products
FOR EACH ROW
EXECUTE FUNCTION public.commercial_invalidate_product_verification();

REVOKE ALL ON FUNCTION
    public.commercial_invalidate_product_verification()
FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
