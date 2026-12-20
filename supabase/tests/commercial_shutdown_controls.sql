BEGIN;
DO $$
DECLARE v_admin uuid := gen_random_uuid(); v_result jsonb; v_error text; v_wallets jsonb; v_transactions bigint;
BEGIN
 INSERT INTO auth.users(id) VALUES(v_admin);
 IF has_function_privilege('authenticated','public.commercial_get_activation_controls()','EXECUTE') OR has_function_privilege('authenticated','public.commercial_shutdown_capability(text,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'protected control role leak'; END IF;
 IF NOT has_function_privilege('service_role','public.commercial_shutdown_capability(text,uuid,text)','EXECUTE') THEN RAISE EXCEPTION 'service role shutdown missing'; END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(w)),'[]'::jsonb) INTO v_wallets FROM public.commercial_wallets w;
 SELECT count(*) INTO v_transactions FROM public.commercial_transactions;
 UPDATE public.commercial_activation_controls SET catalog_enabled=true,funding_enabled=true,sales_enabled=true,supplier_submission_enabled=true WHERE singleton;
 v_result:=public.commercial_shutdown_capability('sales',v_admin,'Synthetic sales shutdown');
 IF v_result->'current'->>'sales' <> 'false' OR v_result->'current'->>'supplier_submission' <> 'false' OR v_result->'current'->>'catalog' <> 'true' OR v_result->'current'->>'funding' <> 'true' THEN RAISE EXCEPTION 'sales dependency failed'; END IF;
 v_result:=public.commercial_shutdown_capability('all',v_admin,'Synthetic emergency shutdown');
 IF v_result->'current' <> '{"catalog":false,"funding":false,"sales":false,"supplier_submission":false}'::jsonb THEN RAISE EXCEPTION 'emergency shutdown failed'; END IF;
 v_result:=public.commercial_shutdown_capability('all',v_admin,'Repeat emergency shutdown');
 IF (v_result->>'changed')::boolean THEN RAISE EXCEPTION 'shutdown not idempotent'; END IF;
 BEGIN PERFORM public.commercial_shutdown_capability('enable',v_admin,'Invalid capability attempt'); RAISE EXCEPTION 'invalid capability allowed'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error=MESSAGE_TEXT; IF v_error <> 'INVALID_SHUTDOWN_CAPABILITY' THEN RAISE; END IF; END;
 IF (SELECT count(*) FROM public.commercial_shutdown_audit WHERE admin_user_id=v_admin) <> 3 THEN RAISE EXCEPTION 'audit count mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM public.commercial_shutdown_audit WHERE admin_user_id=v_admin AND (previous_state IS NULL OR new_state IS NULL OR created_at IS NULL)) THEN RAISE EXCEPTION 'audit incomplete'; END IF;
 IF NOT has_function_privilege('service_role','public.commercial_reconcile_funding_dispute(uuid,text,text,bigint,text,bigint,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'reconciliation access changed'; END IF;
 IF (SELECT coalesce(jsonb_agg(to_jsonb(w)),'[]'::jsonb) FROM public.commercial_wallets w) IS DISTINCT FROM v_wallets OR (SELECT count(*) FROM public.commercial_transactions) <> v_transactions THEN RAISE EXCEPTION 'financial mutation'; END IF;
 RAISE NOTICE 'commercial shutdown: authorization, dependency, atomic idempotent disable, audit, financial isolation passed';
END $$;
ROLLBACK;
