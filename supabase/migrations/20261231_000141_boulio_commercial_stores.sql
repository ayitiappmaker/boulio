BEGIN;
CREATE TABLE public.commercial_stores (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL UNIQUE REFERENCES public.commercial_accounts(id) ON DELETE RESTRICT,
 slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$' AND slug NOT IN ('app','api','www','admin','auth','business','store','stores','mail','email','smtp','ftp','cdn','static','assets','images','status','support','help','docs','blog','dev','staging','sandbox','test','beta','preview','payments','checkout','webhooks','boulio')),
 display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 200),
 description text NOT NULL DEFAULT '' CHECK (length(description)<=2000),
 logo_url text CHECK (logo_url IS NULL OR (length(logo_url)<=2048 AND logo_url ~ '^https://[^[:space:]]+$')),
 is_active boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.commercial_stores ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_stores FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.commercial_get_store(p_account_id uuid)
RETURNS TABLE (slug text, display_name text, description text, logo_url text, is_active boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
 SELECT s.slug,s.display_name,s.description,s.logo_url,s.is_active FROM public.commercial_stores s JOIN public.commercial_accounts a ON a.id=s.account_id
 WHERE s.account_id=p_account_id AND a.account_type='operator' AND a.status='active' AND auth.uid() IS NOT NULL AND public.commercial_has_access(p_account_id,true)
$$;
REVOKE ALL ON FUNCTION public.commercial_get_store(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_get_store(uuid) TO authenticated;
CREATE FUNCTION public.commercial_save_store(p_account_id uuid,p_slug text,p_display_name text,p_description text,p_logo_url text,p_is_active boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF auth.uid() IS NULL OR public.commercial_has_access(p_account_id,true) IS NOT TRUE OR NOT EXISTS (SELECT 1 FROM public.commercial_accounts WHERE id=p_account_id AND account_type='operator' AND status='active') THEN
  RAISE EXCEPTION 'COMMERCIAL_OPERATOR_OWNER_REQUIRED' USING ERRCODE='42501';
 END IF;
 INSERT INTO public.commercial_stores(account_id,slug,display_name,description,logo_url,is_active)
 VALUES (p_account_id,lower(btrim(p_slug)),btrim(p_display_name),coalesce(btrim(p_description),''),nullif(btrim(p_logo_url),''),coalesce(p_is_active,false))
 ON CONFLICT (account_id) DO UPDATE SET slug=excluded.slug,display_name=excluded.display_name,description=excluded.description,logo_url=excluded.logo_url,is_active=excluded.is_active,updated_at=now();
END;
$$;
REVOKE ALL ON FUNCTION public.commercial_save_store(uuid,text,text,text,text,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_save_store(uuid,text,text,text,text,boolean) TO authenticated;
CREATE FUNCTION public.commercial_public_store(p_slug text)
RETURNS TABLE (slug text,display_name text,description text,logo_url text)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
 SELECT s.slug,s.display_name,s.description,s.logo_url FROM public.commercial_stores s JOIN public.commercial_accounts a ON a.id=s.account_id
 WHERE s.slug=p_slug AND s.is_active AND a.status='active' AND a.account_type='operator'
$$;
REVOKE ALL ON FUNCTION public.commercial_public_store(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commercial_public_store(text) TO anon, authenticated;
COMMIT;
