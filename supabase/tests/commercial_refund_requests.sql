BEGIN;
DO $$
DECLARE u_owner uuid := gen_random_uuid(); u_other uuid := gen_random_uuid(); u_admin uuid := gen_random_uuid(); a_id uuid := gen_random_uuid(); w_id uuid := gen_random_uuid(); f_id uuid := gen_random_uuid(); l_id uuid := gen_random_uuid(); r_id uuid; v_error text; v_before jsonb; v_after jsonb; v_report jsonb;
BEGIN
 INSERT INTO auth.users(id) VALUES(u_owner),(u_other),(u_admin);
 INSERT INTO public.commercial_accounts(id,account_type,business_name,contact_email,status) VALUES(a_id,'retailer','Synthetic refund','refund@example.invalid','active');
 INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type) VALUES(a_id,u_owner,'owner','active','retailer');
 INSERT INTO public.commercial_wallets(id,account_id,wallet_type,available_cents) VALUES(w_id,a_id,'business',5000);
 INSERT INTO public.commercial_credit_ledger(id,wallet_id,operation_id,entry_type,available_delta_cents,available_after_cents,reserved_after_cents,deficit_after_cents,reference_type,reference_id) VALUES(l_id,w_id,f_id,'funding',5000,5000,0,0,'commercial_funding',f_id::text);
 INSERT INTO public.commercial_credit_fundings(id,account_id,created_by,request_id,credit_cents,total_cents,stripe_environment,stripe_payment_intent_id,status,credited_ledger_id,credited_at) VALUES(f_id,a_id,u_owner,gen_random_uuid(),5000,5000,'test','pi_synthetic','credited',l_id,now());
 SELECT jsonb_build_object('wallet',to_jsonb(w),'ledger_count',(SELECT count(*) FROM public.commercial_credit_ledger WHERE wallet_id=w_id)) INTO v_before FROM public.commercial_wallets w WHERE id=w_id;
 PERFORM set_config('request.jwt.claim.sub',u_other::text,true);
 BEGIN PERFORM public.commercial_list_refund_requests(a_id); RAISE EXCEPTION 'cross-account list allowed'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error=MESSAGE_TEXT; IF v_error <> 'COMMERCIAL_OWNER_REQUIRED' THEN RAISE; END IF; END;
 BEGIN PERFORM public.commercial_request_funding_refund(a_id,f_id,'Synthetic refund reason'); RAISE EXCEPTION 'cross-account request allowed'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error=MESSAGE_TEXT; IF v_error <> 'COMMERCIAL_OWNER_REQUIRED' THEN RAISE; END IF; END;
 PERFORM set_config('request.jwt.claim.sub',u_owner::text,true);
 r_id := public.commercial_request_funding_refund(a_id,f_id,'Synthetic refund reason');
 IF (public.commercial_list_refund_requests(a_id)->'requests'->0->>'id')::uuid <> r_id THEN RAISE EXCEPTION 'request not visible'; END IF;
 BEGIN PERFORM public.commercial_request_funding_refund(a_id,f_id,'Duplicate refund reason'); RAISE EXCEPTION 'duplicate allowed'; EXCEPTION WHEN unique_violation THEN NULL; END;
 IF has_function_privilege('authenticated','public.commercial_decide_refund_request(uuid,uuid,text,text)','EXECUTE') THEN RAISE EXCEPTION 'admin decision role leak'; END IF;
 PERFORM public.commercial_decide_refund_request(r_id,u_admin,'approved','Reviewed synthetic evidence');
 IF (SELECT count(*) FROM public.commercial_refund_decisions WHERE request_id=r_id AND admin_user_id=u_admin AND decision='approved') <> 1 THEN RAISE EXCEPTION 'decision audit missing'; END IF;
 BEGIN PERFORM public.commercial_decide_refund_request(r_id,u_admin,'approved','Duplicate approval'); RAISE EXCEPTION 'repeat approval allowed'; EXCEPTION WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_error=MESSAGE_TEXT; IF v_error <> 'REFUND_REQUEST_NOT_PENDING' THEN RAISE; END IF; END;
 SELECT jsonb_build_object('wallet',to_jsonb(w),'ledger_count',(SELECT count(*) FROM public.commercial_credit_ledger WHERE wallet_id=w_id)) INTO v_after FROM public.commercial_wallets w WHERE id=w_id;
 IF v_before IS DISTINCT FROM v_after THEN RAISE EXCEPTION 'decision changed wallet or ledger'; END IF;
 RAISE NOTICE 'commercial refund requests: access, duplicate, audit, and no financial mutation passed';

 -- Approved request without refunds.
 v_report := public.commercial_list_refund_requests(a_id)
     ->'requests'->0;

 IF (v_report->>'refunded_cents')::bigint IS DISTINCT FROM 0
 OR (v_report->>'remaining_cents')::bigint IS DISTINCT FROM 5000
 OR v_report->>'reconciliation_status' IS DISTINCT FROM 'not_reconciled'
 THEN
   RAISE EXCEPTION 'incorrect zero refund reporting: %', v_report;
 END IF;

 RAISE NOTICE 'PASS: Zero refund reporting';

 -- Partial refund against synthetic funding.
 PERFORM public.commercial_apply_funding_refund(
   f_id,
   're_ReportingPartial' || replace(f_id::text,'-',''),
   'evt_reporting_partial_' || f_id::text,
   'pi_synthetic',1000,'usd','test'
 );

 v_report := public.commercial_list_refund_requests(a_id)
     ->'requests'->0;

 IF (v_report->>'refunded_cents')::bigint IS DISTINCT FROM 1000
 OR (v_report->>'remaining_cents')::bigint IS DISTINCT FROM 4000
 OR v_report->>'reconciliation_status' IS DISTINCT FROM 'partially_reconciled'
 THEN
   RAISE EXCEPTION 'incorrect partial refund reporting: %', v_report;
 END IF;

 RAISE NOTICE 'PASS: Partial refund reporting';

 -- Complete the synthetic refund.
 PERFORM public.commercial_apply_funding_refund(
   f_id,
   're_ReportingFull' || replace(f_id::text,'-',''),
   'evt_reporting_full_' || f_id::text,
   'pi_synthetic',4000,'usd','test'
 );

 v_report := public.commercial_list_refund_requests(a_id)
     ->'requests'->0;

 IF (v_report->>'refunded_cents')::bigint IS DISTINCT FROM 5000
 OR (v_report->>'remaining_cents')::bigint IS DISTINCT FROM 0
 OR v_report->>'reconciliation_status' IS DISTINCT FROM 'reconciled'
 THEN
   RAISE EXCEPTION 'incorrect full refund reporting: %', v_report;
 END IF;

 RAISE NOTICE 'PASS: Full refund reporting';

END $$;
ROLLBACK;
