BEGIN;
CREATE FUNCTION public.commercial_admin_overview()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
SELECT pg_catalog.jsonb_build_object(
 'total_accounts', (SELECT count(*) FROM public.commercial_accounts),
 'active_resellers', (SELECT count(*) FROM public.commercial_accounts WHERE account_type = 'retailer' AND status = 'active'),
 'active_operators', (SELECT count(*) FROM public.commercial_accounts WHERE account_type = 'operator' AND status = 'active'),
 'available_cents', (SELECT coalesce(sum(available_cents),0) FROM public.commercial_wallets),
 'reserved_cents', (SELECT coalesce(sum(reserved_cents),0) FROM public.commercial_wallets),
 'deficit_cents', (SELECT coalesce(sum(deficit_cents),0) FROM public.commercial_wallets),
 'unresolved_count', (SELECT count(*) FROM public.commercial_transactions WHERE status IN ('reserved','processing','unresolved'))
);
$$;
REVOKE ALL ON FUNCTION public.commercial_admin_overview() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commercial_admin_overview() TO service_role;
COMMIT;
