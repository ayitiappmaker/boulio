BEGIN;

DO $test$
DECLARE
  reseller uuid := gen_random_uuid();
  operator_user uuid := gen_random_uuid();
  agent_user uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  reseller_account uuid;
  operator_account uuid;
  empty_account uuid;
  wallet_id uuid;
  operator_wallet_id uuid;
  agent_wallet_id uuid;
  agent_membership_id uuid;
  agent_id uuid;
  product_id uuid;
  ledger_id uuid;
  settlement_id uuid;
  result jsonb;
  first_id uuid;
  first_time timestamptz;
  v_error text;
BEGIN
  IF current_database() = 'boulio_sandbox' THEN RAISE EXCEPTION 'sandbox database forbidden'; END IF;
  INSERT INTO auth.users(id) VALUES (reseller), (operator_user), (agent_user), (outsider);
  INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status)
    VALUES ('retailer','History reseller','history-reseller@example.invalid','active') RETURNING id INTO reseller_account;
  INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status)
    VALUES ('operator','History operator','history-operator@example.invalid','active') RETURNING id INTO operator_account;
  INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status)
    VALUES ('operator','Empty operator','history-empty@example.invalid','active') RETURNING id INTO empty_account;
  INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type)
    VALUES (reseller_account,reseller,'owner','active','retailer'),
           (operator_account,operator_user,'owner','active','operator'),
           (empty_account,operator_user,'owner','active','operator');
  INSERT INTO public.commercial_wallets(account_id,wallet_type) VALUES (reseller_account,'business') RETURNING id INTO wallet_id;
  INSERT INTO public.commercial_wallets(account_id,wallet_type) VALUES (operator_account,'business') RETURNING id INTO operator_wallet_id;
  INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type)
    VALUES (operator_account,agent_user,'agent','active','operator') RETURNING id INTO agent_membership_id;
  INSERT INTO public.commercial_agents(operator_account_id,membership_id,display_name,status)
    VALUES (operator_account,agent_membership_id,'Synthetic agent','active') RETURNING id INTO agent_id;
  INSERT INTO public.commercial_wallets(account_id,agent_id,wallet_type)
    VALUES (operator_account,agent_id,'agent') RETURNING id INTO agent_wallet_id;
  INSERT INTO public.commercial_supplier_products(supplier,supplier_environment,supplier_product_id,country_code,carrier,product_type,product_name,supplier_cost_usd,supplier_fee_usd,recipient_benefits,source_fetched_at)
    VALUES ('dtone','preproduction','h06-history-synthetic','HTI','Digicel','airtime','Synthetic recharge',1,0,'[{}]'::jsonb,now()) RETURNING id INTO product_id;
  UPDATE public.commercial_supplier_products SET fulfillment_mode='fixed', active=true WHERE id=product_id;

  FOR n IN 1..22 LOOP
    INSERT INTO public.commercial_credit_ledger(wallet_id,operation_id,entry_type,available_delta_cents,reserved_delta_cents,available_after_cents,reserved_after_cents,deficit_after_cents,reference_type,reference_id)
      VALUES (wallet_id,gen_random_uuid(),'reserve',-100,100,0,100,0,'test',n::text) RETURNING id INTO ledger_id;
    INSERT INTO public.commercial_credit_ledger(wallet_id,operation_id,entry_type,available_delta_cents,reserved_delta_cents,available_after_cents,reserved_after_cents,deficit_after_cents,reference_type,reference_id)
      VALUES (wallet_id,gen_random_uuid(),'release',100,-100,100,0,0,'test',n::text) RETURNING id INTO settlement_id;
    INSERT INTO public.commercial_transactions(account_id,wallet_id,created_by,request_id,product_id,supplier,supplier_environment,supplier_product_id,product_name,carrier,product_type,recipient_phone,recipient_benefits,supplier_cost_cents,supplier_fee_cents,purchase_cents,selling_cents,reservation_ledger_id,settlement_ledger_id,status,created_at)
      VALUES (reseller_account,wallet_id,reseller,gen_random_uuid(),product_id,'dtone','preproduction','h06-history-synthetic','Synthetic recharge','Digicel','airtime','+50912345678','[]'::jsonb,100,0,100,120,ledger_id,settlement_id,'failed',now()-n*interval '1 minute');
  END LOOP;
  INSERT INTO public.commercial_credit_ledger(wallet_id,operation_id,entry_type,available_delta_cents,reserved_delta_cents,available_after_cents,reserved_after_cents,deficit_after_cents,reference_type,reference_id)
    VALUES (operator_wallet_id,gen_random_uuid(),'reserve',-100,100,0,100,0,'test','operator') RETURNING id INTO ledger_id;
  INSERT INTO public.commercial_credit_ledger(wallet_id,operation_id,entry_type,available_delta_cents,reserved_delta_cents,available_after_cents,reserved_after_cents,deficit_after_cents,reference_type,reference_id)
    VALUES (operator_wallet_id,gen_random_uuid(),'release',100,-100,100,0,0,'test','operator') RETURNING id INTO settlement_id;
  INSERT INTO public.commercial_transactions(account_id,wallet_id,created_by,request_id,product_id,supplier,supplier_environment,supplier_product_id,product_name,carrier,product_type,recipient_phone,recipient_benefits,supplier_cost_cents,supplier_fee_cents,purchase_cents,selling_cents,reservation_ledger_id,settlement_ledger_id,status)
    VALUES (operator_account,operator_wallet_id,operator_user,gen_random_uuid(),product_id,'dtone','preproduction','h06-history-synthetic','Synthetic recharge','Digicel','airtime','+50912345678','[]'::jsonb,100,0,100,120,ledger_id,settlement_id,'failed');
  INSERT INTO public.commercial_credit_ledger(wallet_id,operation_id,entry_type,available_delta_cents,reserved_delta_cents,available_after_cents,reserved_after_cents,deficit_after_cents,reference_type,reference_id)
    VALUES (agent_wallet_id,gen_random_uuid(),'reserve',-100,100,0,100,0,'test','agent') RETURNING id INTO ledger_id;
  INSERT INTO public.commercial_credit_ledger(wallet_id,operation_id,entry_type,available_delta_cents,reserved_delta_cents,available_after_cents,reserved_after_cents,deficit_after_cents,reference_type,reference_id)
    VALUES (agent_wallet_id,gen_random_uuid(),'release',100,-100,100,0,0,'test','agent') RETURNING id INTO settlement_id;
  INSERT INTO public.commercial_transactions(account_id,wallet_id,created_by,request_id,product_id,supplier,supplier_environment,supplier_product_id,product_name,carrier,product_type,recipient_phone,recipient_benefits,supplier_cost_cents,supplier_fee_cents,purchase_cents,selling_cents,reservation_ledger_id,settlement_ledger_id,status)
    VALUES (operator_account,agent_wallet_id,agent_user,gen_random_uuid(),product_id,'dtone','preproduction','h06-history-synthetic','Synthetic recharge','Digicel','airtime','+50912345678','[]'::jsonb,100,0,100,120,ledger_id,settlement_id,'failed');

  PERFORM set_config('request.jwt.claim.sub',reseller::text,true);
  SELECT jsonb_agg(to_jsonb(t)) INTO result FROM public.commercial_transaction_history(reseller_account,20) t;
  IF jsonb_array_length(result) <> 21 THEN RAISE EXCEPTION 'reseller first page length'; END IF;
  IF result->0->>'recipient_phone_masked' <> '+509******78' THEN RAISE EXCEPTION 'recipient not masked'; END IF;
  IF (result->0 ? 'supplier_cost_cents') OR (result->0 ? 'recipient_phone') THEN RAISE EXCEPTION 'internal data exposed'; END IF;
  first_id := (result->19->>'transaction_id')::uuid;
  first_time := (result->19->>'created_at')::timestamptz;
  SELECT jsonb_agg(to_jsonb(t)) INTO result FROM public.commercial_transaction_history(reseller_account,20,first_time,first_id) t;
  IF jsonb_array_length(result) <> 2 THEN RAISE EXCEPTION 'pagination failed'; END IF;

  BEGIN
    PERFORM public.commercial_transaction_history(operator_account,20);
    RAISE EXCEPTION 'cross-account accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  UPDATE public.commercial_memberships SET status='suspended' WHERE account_id=reseller_account;
  BEGIN
    PERFORM public.commercial_transaction_history(reseller_account,20);
    RAISE EXCEPTION 'suspended accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub',operator_user::text,true);
  IF (SELECT count(*) FROM public.commercial_transaction_history(operator_account,20)) <> 2 THEN RAISE EXCEPTION 'operator history failed'; END IF;
  IF (SELECT count(*) FROM public.commercial_transaction_history(empty_account,20)) <> 0 THEN RAISE EXCEPTION 'empty account failed'; END IF;
  PERFORM set_config('request.jwt.claim.sub',agent_user::text,true);
  IF (SELECT count(*) FROM public.commercial_transaction_history(operator_account,20)) <> 1 THEN RAISE EXCEPTION 'agent role visibility failed'; END IF;
  UPDATE public.commercial_agents SET status='suspended' WHERE id=agent_id;
  BEGIN
    PERFORM public.commercial_transaction_history(operator_account,20);
    RAISE EXCEPTION 'suspended agent accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub',outsider::text,true);
  BEGIN
    PERFORM public.commercial_transaction_history(operator_account,20);
    RAISE EXCEPTION 'outsider accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF has_table_privilege('authenticated','public.commercial_transactions','SELECT') THEN RAISE EXCEPTION 'direct table access granted'; END IF;
  IF NOT has_function_privilege('authenticated','public.commercial_transaction_history(uuid,integer,timestamptz,uuid)','EXECUTE') THEN RAISE EXCEPTION 'RPC unavailable'; END IF;
  IF has_function_privilege('anon','public.commercial_transaction_history(uuid,integer,timestamptz,uuid)','EXECUTE') THEN RAISE EXCEPTION 'anonymous RPC access'; END IF;
  RAISE NOTICE 'commercial history authorization, masking, empty account, pagination and isolation passed';
END $test$;

ROLLBACK;
