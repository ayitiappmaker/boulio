BEGIN;

CREATE FUNCTION public.commercial_update_business_profile(
  p_account_id uuid,
  p_business_name text,
  p_contact_email text,
  p_contact_phone text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.commercial_accounts%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL
     OR p_account_id IS NULL
     OR public.commercial_has_access(p_account_id, true) IS NOT TRUE THEN
    RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;

  IF p_business_name IS NULL
     OR length(btrim(p_business_name)) NOT BETWEEN 1 AND 200
     OR p_contact_email IS NULL
     OR length(btrim(p_contact_email)) NOT BETWEEN 1 AND 254
     OR btrim(p_contact_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     OR length(btrim(coalesce(p_contact_phone, ''))) > 40 THEN
    RAISE EXCEPTION 'INVALID_BUSINESS_PROFILE' USING ERRCODE = '22023';
  END IF;

  UPDATE public.commercial_accounts a
  SET business_name = btrim(p_business_name),
      contact_email = lower(btrim(p_contact_email)),
      contact_phone = nullif(btrim(p_contact_phone), ''),
      updated_at = now()
  WHERE a.id = p_account_id
    AND a.status = 'active'
    AND public.commercial_has_access(a.id, true)
  RETURNING a.* INTO v_account;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'business_name', v_account.business_name,
    'contact_email', v_account.contact_email,
    'contact_phone', v_account.contact_phone
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commercial_update_business_profile(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_update_business_profile(uuid,text,text,text)
  TO authenticated;

COMMIT;
