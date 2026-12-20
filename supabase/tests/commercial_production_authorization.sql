BEGIN;
DO $test$
DECLARE
  v_product uuid;
  v_before bigint;
  v_error text;
BEGIN
  IF current_database() = 'boulio_sandbox' THEN RAISE EXCEPTION 'sandbox database forbidden'; END IF;
  SELECT count(*) INTO v_before FROM public.commercial_transactions;
  -- 1. Default deny.
  BEGIN PERFORM public.commercial_sale_environment(); RAISE EXCEPTION 'default deny failed';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    IF v_error <> 'COMMERCIAL_SALES_NOT_ENABLED' THEN RAISE; END IF;
  END;
  -- 2. Sales alone cannot authorize supplier submission.
  UPDATE public.commercial_activation_controls SET sales_enabled = true WHERE singleton;
  BEGIN PERFORM public.commercial_sale_environment(); RAISE EXCEPTION 'sales-only deny failed';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    IF v_error <> 'COMMERCIAL_SALES_NOT_ENABLED' THEN RAISE; END IF;
  END;
  -- 3. Both controls resolve production.
  UPDATE public.commercial_activation_controls SET supplier_submission_enabled = true WHERE singleton;
  IF public.commercial_sale_environment() <> 'production' THEN RAISE EXCEPTION 'production resolver failed'; END IF;
  -- 4. Mismatch rejected by preparation before any financial mutation.
  BEGIN
    PERFORM public.commercial_prepare_sale(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'preproduction');
    RAISE EXCEPTION 'mismatch accepted';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    IF v_error <> 'COMMERCIAL_SUPPLIER_ENVIRONMENT_MISMATCH' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.commercial_transactions) <> v_before THEN RAISE EXCEPTION 'transaction mutation'; END IF;
  -- 5. Unverified products cannot activate, and sale selection requires verification.
  INSERT INTO public.commercial_supplier_products(supplier,supplier_environment,supplier_product_id,country_code,carrier,product_type,product_name,supplier_cost_usd,supplier_fee_usd,recipient_benefits,active,source_fetched_at)
  VALUES ('dtone','production','synthetic-0542','HTI','Digicel','airtime','Synthetic',1,0,'[{}]'::jsonb,false,now()) RETURNING id INTO v_product;
  BEGIN
    UPDATE public.commercial_supplier_products SET active = true WHERE id = v_product;
    RAISE EXCEPTION 'unverified activation accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF position('verified_at IS NOT NULL' in pg_get_functiondef('public.commercial_reserve_transaction(uuid,uuid,uuid,text,bigint,bigint)'::regprocedure)) = 0 THEN RAISE EXCEPTION 'sale verification guard missing'; END IF;
  -- 6. Shutdown blocks preparation.
  UPDATE public.commercial_activation_controls SET supplier_submission_enabled = false, sales_enabled = false WHERE singleton;
  BEGIN
    PERFORM public.commercial_prepare_sale(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'production');
    RAISE EXCEPTION 'shutdown bypass';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    IF v_error <> 'COMMERCIAL_SALES_NOT_ENABLED' THEN RAISE; END IF;
  END;
  -- 7. Reconciliation remains service-only and independent of sales control.
  IF NOT has_function_privilege('service_role','public.commercial_reconcile_funding_dispute(uuid,text,text,bigint,text,bigint,text,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.commercial_reconcile_funding_dispute(uuid,text,text,bigint,text,bigint,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'reconciliation privilege mismatch'; END IF;
  UPDATE public.commercial_activation_controls SET live_funding_environment_configured = true WHERE singleton;
  BEGIN
    PERFORM public.commercial_reconcile_funding_dispute(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'reconciliation inaccessible';
  EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    IF v_error <> 'INVALID_DISPUTE_EVIDENCE' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.commercial_transactions) <> v_before THEN RAISE EXCEPTION 'unexpected sale'; END IF;
  RAISE NOTICE '05P.05.42: seven checks passed';
END $test$;
ROLLBACK;
