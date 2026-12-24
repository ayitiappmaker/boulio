BEGIN;
DO $$
DECLARE u_owner uuid := gen_random_uuid(); u_other uuid := gen_random_uuid(); u_admin uuid := gen_random_uuid(); a_id uuid := gen_random_uuid(); w_id uuid := gen_random_uuid(); f_id uuid := gen_random_uuid(); l_id uuid := gen_random_uuid(); r_id uuid; v_error text; v_before jsonb; v_after jsonb;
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

DECLARE
    e1 uuid := gen_random_uuid();
    e2 uuid := gen_random_uuid();
    e3 uuid := gen_random_uuid();
    e4 uuid := gen_random_uuid();
    result jsonb;
BEGIN

    -- Cross-environment authorization.
    BEGIN
        PERFORM public.commercial_prepare_refund_execution(
            e1,r_id,u_admin,'live',1000
        );
        RAISE EXCEPTION 'cross-environment refund allowed';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'INVALID_REFUND_AUTHORIZATION' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Cross-environment refund rejected';

    -- Insufficient available credit.
    UPDATE public.commercial_wallets
    SET available_cents = 500
    WHERE id = w_id;

    BEGIN
        PERFORM public.commercial_prepare_refund_execution(
            e1,r_id,u_admin,'test',1000
        );
        RAISE EXCEPTION 'insufficient credit refund allowed';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'INSUFFICIENT_REFUND_CREDIT' THEN
            RAISE;
        END IF;
    END;

    UPDATE public.commercial_wallets
    SET available_cents = 5000
    WHERE id = w_id;

    RAISE NOTICE 'PASS: Insufficient available credit rejected';

    -- Excessive refund.
    BEGIN
        PERFORM public.commercial_prepare_refund_execution(
            e1,r_id,u_admin,'test',5001
        );
        RAISE EXCEPTION 'excessive refund allowed';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'REFUND_EXCEEDS_APPROVAL' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Excessive refund rejected';

    -- Prepare first partial refund.
    result := public.commercial_prepare_refund_execution(
        e1,r_id,u_admin,'test',2000
    );

    IF result->>'result' IS DISTINCT FROM 'prepared' THEN
        RAISE EXCEPTION 'preparation failed';
    END IF;

    RAISE NOTICE 'PASS: Partial refund prepared';

    -- Spending restriction.
    BEGIN
        PERFORM public.commercial_assert_spending_allowed(a_id);
        RAISE EXCEPTION 'spending allowed';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'COMMERCIAL_REFUND_RESTRICTION' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Wallet spending blocked';

    -- Preparation replay.
    result := public.commercial_prepare_refund_execution(
        e1,r_id,u_admin,'test',2000
    );

    IF result->>'result' IS DISTINCT FROM 'idempotent_replay'
       OR result->>'submission_authorized'
          IS DISTINCT FROM 'false'
    THEN
        RAISE EXCEPTION 'unsafe preparation replay';
    END IF;

    RAISE NOTICE 'PASS: Preparation replay protected';

    -- Concurrent unresolved execution denied.
    BEGIN
        PERFORM public.commercial_prepare_refund_execution(
            e2,r_id,u_admin,'test',1000
        );
        RAISE EXCEPTION 'second execution allowed';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'COMMERCIAL_REFUND_RESTRICTION' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Second unresolved execution denied';

    -- First submission claim.
    result := public.commercial_claim_refund_submission(
        e1,u_admin,'test'
    );

    IF result->>'submission_authorized'
       IS DISTINCT FROM 'true'
    THEN
        RAISE EXCEPTION 'first claim denied';
    END IF;

    RAISE NOTICE 'PASS: First submission authorized';

    -- Duplicate claim.
    result := public.commercial_claim_refund_submission(
        e1,u_admin,'test'
    );

    IF result->>'submission_authorized'
       IS DISTINCT FROM 'false'
    THEN
        RAISE EXCEPTION 'duplicate submission authorized';
    END IF;

    RAISE NOTICE 'PASS: Duplicate submission denied';

    -- Unknown outcome.
    result := public.commercial_record_refund_outcome(
        e1,'test','outcome_unknown'
    );

    IF result->>'execution_status'
       IS DISTINCT FROM 'outcome_unknown'
    THEN
        RAISE EXCEPTION 'unknown outcome not preserved';
    END IF;

    BEGIN
        PERFORM public.commercial_assert_spending_allowed(a_id);
        RAISE EXCEPTION 'unknown outcome released spending';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'COMMERCIAL_REFUND_RESTRICTION' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Unknown outcome maintains protection';

    -- Successful refund.
    result := public.commercial_record_refund_outcome(
        e1,'test','succeeded',
        're_SyntheticCommercial1',
        'pi_synthetic',2000,'usd'
    );

    IF result->>'execution_status'
       IS DISTINCT FROM 'reconciled'
    THEN
        RAISE EXCEPTION 'refund reconciliation failed: %',result;
    END IF;

    IF (SELECT available_cents
        FROM public.commercial_wallets WHERE id=w_id)
        IS DISTINCT FROM 3000::bigint
    THEN
        RAISE EXCEPTION 'incorrect wallet deduction';
    END IF;

    PERFORM public.commercial_assert_spending_allowed(a_id);

    RAISE NOTICE 'PASS: Partial refund reconciled and spending released';

    -- Duplicate webhook reconciliation.
    PERFORM public.commercial_apply_funding_refund(
        f_id,'re_SyntheticCommercial1',
        'evt_synthetic_replay',
        'pi_synthetic',2000,'usd','test'
    );

    IF (SELECT available_cents
        FROM public.commercial_wallets WHERE id=w_id)
        IS DISTINCT FROM 3000::bigint
    THEN
        RAISE EXCEPTION 'duplicate wallet deduction';
    END IF;

    RAISE NOTICE 'PASS: Duplicate webhook causes no deduction';

    -- Remaining approved amount.
    BEGIN
        PERFORM public.commercial_prepare_refund_execution(
            e2,r_id,u_admin,'test',3001
        );
        RAISE EXCEPTION 'remaining approval exceeded';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'REFUND_EXCEEDS_APPROVAL' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Cumulative approval enforced';

    -- Prepared cancellation.
    PERFORM public.commercial_prepare_refund_execution(
        e2,r_id,u_admin,'test',3000
    );

    result := public.commercial_cancel_prepared_refund(
        e2,u_admin,'test'
    );

    IF result->>'result'
       IS DISTINCT FROM 'canceled_before_submission'
    THEN
        RAISE EXCEPTION 'cancellation failed';
    END IF;

    PERFORM public.commercial_assert_spending_allowed(a_id);

    RAISE NOTICE 'PASS: Prepared cancellation releases spending';

    -- Verified failed refund.
    PERFORM public.commercial_prepare_refund_execution(
        e3,r_id,u_admin,'test',3000
    );

    PERFORM public.commercial_claim_refund_submission(
        e3,u_admin,'test'
    );

    result := public.commercial_record_refund_outcome(
        e3,'test','failed',
        're_SyntheticCommercialFailed',
        'pi_synthetic',3000,'usd'
    );

    IF result->>'execution_status'
       IS DISTINCT FROM 'failed'
    THEN
        RAISE EXCEPTION 'failure not recorded';
    END IF;

    IF (SELECT available_cents
        FROM public.commercial_wallets WHERE id=w_id)
        IS DISTINCT FROM 3000::bigint
    THEN
        RAISE EXCEPTION 'failed refund changed wallet';
    END IF;

    PERFORM public.commercial_assert_spending_allowed(a_id);

    RAISE NOTICE 'PASS: Verified failure preserves credit';

    -- Refund remaining balance.
    PERFORM public.commercial_prepare_refund_execution(
        e4,r_id,u_admin,'test',3000
    );

    PERFORM public.commercial_claim_refund_submission(
        e4,u_admin,'test'
    );

    result := public.commercial_record_refund_outcome(
        e4,'test','succeeded',
        're_SyntheticCommercial2',
        'pi_synthetic',3000,'usd'
    );

    IF result->>'execution_status'
       IS DISTINCT FROM 'reconciled'
    THEN
        RAISE EXCEPTION 'final refund reconciliation failed';
    END IF;

    IF (SELECT available_cents
        FROM public.commercial_wallets WHERE id=w_id)
        IS DISTINCT FROM 0::bigint
    THEN
        RAISE EXCEPTION 'final wallet balance incorrect';
    END IF;

    IF (SELECT sum(amount_cents)
        FROM public.commercial_funding_refunds
        WHERE funding_id=f_id)
        IS DISTINCT FROM 5000::numeric
    THEN
        RAISE EXCEPTION 'incorrect cumulative refund';
    END IF;

    RAISE NOTICE 'PASS: Full cumulative refund reconciled';

    -- Further refunds prohibited.
    BEGIN
        PERFORM public.commercial_prepare_refund_execution(
            gen_random_uuid(),r_id,u_admin,'test',1
        );
        RAISE EXCEPTION 'additional refund allowed';
    EXCEPTION WHEN OTHERS THEN
        IF SQLERRM <> 'REFUND_EXCEEDS_APPROVAL' THEN
            RAISE;
        END IF;
    END;

    RAISE NOTICE 'PASS: Additional refund rejected';

END;

END $$;
ROLLBACK;
