BEGIN;
DO $$
DECLARE v_account uuid; v_summary jsonb;
BEGIN
 IF has_function_privilege('authenticated','public.commercial_admin_overview()','EXECUTE') THEN RAISE EXCEPTION 'admin overview role leak'; END IF;
 IF NOT has_function_privilege('service_role','public.commercial_admin_overview()','EXECUTE') THEN RAISE EXCEPTION 'service role missing'; END IF;
 INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status)
 VALUES ('retailer','Synthetic admin test','test@example.invalid','active') RETURNING id INTO v_account;
 INSERT INTO public.commercial_wallets(account_id,wallet_type,available_cents,reserved_cents,deficit_cents)
 VALUES (v_account,'business',1234,56,7);
 SELECT public.commercial_admin_overview() INTO v_summary;
 IF (v_summary->>'total_accounts')::bigint <> (SELECT count(*) FROM public.commercial_accounts)
 OR (v_summary->>'active_resellers')::bigint <> (SELECT count(*) FROM public.commercial_accounts WHERE account_type='retailer' AND status='active')
 OR (v_summary->>'available_cents')::bigint <> (SELECT sum(available_cents) FROM public.commercial_wallets)
 OR (v_summary->>'reserved_cents')::bigint <> (SELECT sum(reserved_cents) FROM public.commercial_wallets)
 OR (v_summary->>'deficit_cents')::bigint <> (SELECT sum(deficit_cents) FROM public.commercial_wallets)
 THEN RAISE EXCEPTION 'commercial overview mismatch'; END IF;
 RAISE NOTICE 'commercial overview accuracy and authorization passed';
END $$;
ROLLBACK;
