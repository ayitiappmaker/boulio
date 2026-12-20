BEGIN;
CREATE TABLE public.commercial_shutdown_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 admin_user_id uuid NOT NULL REFERENCES auth.users(id),
 capability text NOT NULL CHECK (capability IN ('catalog','funding','sales','supplier_submission','all')),
 reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 1000),
 previous_state jsonb NOT NULL,
 new_state jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.commercial_shutdown_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_shutdown_audit FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.commercial_shutdown_audit TO service_role;

CREATE FUNCTION public.commercial_get_activation_controls()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT jsonb_build_object('catalog',catalog_enabled,'funding',funding_enabled,'sales',sales_enabled,'supplier_submission',supplier_submission_enabled,'updated_at',updated_at)
 FROM public.commercial_activation_controls WHERE singleton=true;
$$;
REVOKE ALL ON FUNCTION public.commercial_get_activation_controls() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commercial_get_activation_controls() TO service_role;

CREATE FUNCTION public.commercial_shutdown_capability(p_capability text,p_admin_user_id uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_before public.commercial_activation_controls%ROWTYPE; v_after public.commercial_activation_controls%ROWTYPE; v_previous jsonb; v_new jsonb;
BEGIN
 IF p_capability IS NULL OR p_capability NOT IN ('catalog','funding','sales','supplier_submission','all') THEN RAISE EXCEPTION 'INVALID_SHUTDOWN_CAPABILITY'; END IF;
 IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'INVALID_SHUTDOWN_REASON'; END IF;
 IF p_admin_user_id IS NULL OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_admin_user_id) THEN RAISE EXCEPTION 'INVALID_ADMIN_USER'; END IF;
 SELECT * INTO STRICT v_before FROM public.commercial_activation_controls WHERE singleton=true FOR UPDATE;
 v_previous := jsonb_build_object('catalog',v_before.catalog_enabled,'funding',v_before.funding_enabled,'sales',v_before.sales_enabled,'supplier_submission',v_before.supplier_submission_enabled);
 UPDATE public.commercial_activation_controls SET
  catalog_enabled = catalog_enabled AND p_capability NOT IN ('catalog','all'),
  funding_enabled = funding_enabled AND p_capability NOT IN ('funding','all'),
  sales_enabled = sales_enabled AND p_capability NOT IN ('sales','all'),
  supplier_submission_enabled = supplier_submission_enabled AND p_capability NOT IN ('supplier_submission','sales','all'),
  updated_at = now()
 WHERE singleton=true RETURNING * INTO v_after;
 v_new := jsonb_build_object('catalog',v_after.catalog_enabled,'funding',v_after.funding_enabled,'sales',v_after.sales_enabled,'supplier_submission',v_after.supplier_submission_enabled);
 INSERT INTO public.commercial_shutdown_audit(admin_user_id,capability,reason,previous_state,new_state)
 VALUES(p_admin_user_id,p_capability,btrim(p_reason),v_previous,v_new);
 RETURN jsonb_build_object('previous',v_previous,'current',v_new,'changed',v_previous IS DISTINCT FROM v_new);
END; $$;
REVOKE ALL ON FUNCTION public.commercial_shutdown_capability(text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commercial_shutdown_capability(text,uuid,text) TO service_role;
COMMIT;
