BEGIN;

DO $test$
DECLARE
  v_reseller uuid := gen_random_uuid();
  v_operator uuid := gen_random_uuid();
  v_agent uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_reseller_account uuid;
  v_operator_account uuid;
  v_membership uuid;
  v_result jsonb;
BEGIN
  IF current_database() = 'boulio_sandbox' THEN RAISE EXCEPTION 'sandbox database forbidden'; END IF;
  INSERT INTO auth.users(id) VALUES (v_reseller),(v_operator),(v_agent),(v_outsider);
  INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status)
    VALUES ('retailer','Original reseller','contact-reseller@example.invalid','active') RETURNING id INTO v_reseller_account;
  INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status)
    VALUES ('operator','Original operator','contact-operator@example.invalid','active') RETURNING id INTO v_operator_account;
  INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type) VALUES
    (v_reseller_account,v_reseller,'owner','active','retailer'),
    (v_operator_account,v_operator,'owner','active','operator');
  INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type)
    VALUES (v_operator_account,v_agent,'agent','active','operator') RETURNING id INTO v_membership;
  INSERT INTO public.commercial_agents(operator_account_id,membership_id,display_name,status)
    VALUES (v_operator_account,v_membership,'Synthetic agent','active');

  PERFORM set_config('request.jwt.claim.sub',v_reseller::text,true);
  SELECT public.commercial_update_business_profile(v_reseller_account,'  Updated reseller  ','  CONTACT@EXAMPLE.INVALID  ','  +50912345678  ') INTO v_result;
  IF v_result->>'business_name' <> 'Updated reseller'
     OR v_result->>'contact_email' <> 'contact@example.invalid'
     OR v_result->>'contact_phone' <> '+50912345678' THEN RAISE EXCEPTION 'normalization failed'; END IF;
  IF (SELECT business_name FROM public.commercial_accounts WHERE id=v_reseller_account) <> 'Updated reseller'
     OR (SELECT account_type FROM public.commercial_accounts WHERE id=v_reseller_account) <> 'retailer'
     OR (SELECT status FROM public.commercial_accounts WHERE id=v_reseller_account) <> 'active' THEN
    RAISE EXCEPTION 'profile isolation failed';
  END IF;
  BEGIN
    PERFORM public.commercial_update_business_profile(v_reseller_account,' ','bad-email',NULL);
    RAISE EXCEPTION 'invalid input accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.commercial_update_business_profile(v_operator_account,'Cross account','cross@example.invalid',NULL);
    RAISE EXCEPTION 'cross-account update accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  PERFORM set_config('request.jwt.claim.sub',v_operator::text,true);
  PERFORM public.commercial_update_business_profile(v_operator_account,'Updated operator','operator-contact@example.invalid',NULL);
  IF (SELECT business_name FROM public.commercial_accounts WHERE id=v_operator_account) <> 'Updated operator' THEN RAISE EXCEPTION 'operator owner update failed'; END IF;
  UPDATE public.commercial_memberships SET status='suspended' WHERE account_id=v_operator_account AND user_id=v_operator;
  BEGIN
    PERFORM public.commercial_update_business_profile(v_operator_account,'Suspended owner edit','owner@example.invalid',NULL);
    RAISE EXCEPTION 'suspended membership update accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.commercial_memberships SET status='active' WHERE account_id=v_operator_account AND user_id=v_operator;
  PERFORM set_config('request.jwt.claim.sub',v_agent::text,true);
  BEGIN
    PERFORM public.commercial_update_business_profile(v_operator_account,'Agent edit','agent-contact@example.invalid',NULL);
    RAISE EXCEPTION 'agent update accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_operator::text,true);
  UPDATE public.commercial_accounts SET status='suspended' WHERE id=v_operator_account;
  BEGIN
    PERFORM public.commercial_update_business_profile(v_operator_account,'Suspended edit','suspended@example.invalid',NULL);
    RAISE EXCEPTION 'suspended account update accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub',v_outsider::text,true);
  BEGIN
    PERFORM public.commercial_update_business_profile(v_reseller_account,'Outsider edit','outsider@example.invalid',NULL);
    RAISE EXCEPTION 'unauthorized update accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF has_table_privilege('authenticated','public.commercial_accounts','UPDATE') THEN RAISE EXCEPTION 'direct table update granted'; END IF;
  IF has_function_privilege('anon','public.commercial_update_business_profile(uuid,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'anonymous update granted'; END IF;
  RAISE NOTICE 'business profile owner authorization, validation and field isolation passed';
END $test$;

ROLLBACK;
