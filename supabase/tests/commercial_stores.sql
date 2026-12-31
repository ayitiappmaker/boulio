BEGIN;
DO $test$
DECLARE owner_id uuid:=gen_random_uuid(); agent_id uuid:=gen_random_uuid(); outsider_id uuid:=gen_random_uuid(); v_account_id uuid; other_id uuid; membership_id uuid;
BEGIN
 IF current_database()='boulio_sandbox' THEN RAISE EXCEPTION 'sandbox database forbidden'; END IF;
 INSERT INTO auth.users(id) VALUES(owner_id),(agent_id),(outsider_id);
 INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status) VALUES('operator','Store operator','store@example.invalid','active') RETURNING id INTO v_account_id;
 INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status) VALUES('operator','Other operator','other@example.invalid','active') RETURNING id INTO other_id;
 INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type) VALUES(v_account_id,owner_id,'owner','active','operator'),(v_account_id,agent_id,'agent','active','operator'),(other_id,outsider_id,'owner','active','operator');
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM public.commercial_save_store(v_account_id,' Caribbean-Grocery ','Caribbean Grocery','Welcome',NULL,true);
 IF (SELECT slug FROM public.commercial_stores WHERE account_id=v_account_id) <> 'caribbean-grocery' THEN RAISE EXCEPTION 'slug normalization failed'; END IF;
 IF (SELECT count(*) FROM public.commercial_public_store('caribbean-grocery'))<>1 THEN RAISE EXCEPTION 'published lookup failed'; END IF;
 IF (SELECT count(*) FROM public.commercial_get_store(v_account_id))<>1 THEN RAISE EXCEPTION 'owner lookup failed'; END IF;
 PERFORM set_config('request.jwt.claim.sub',outsider_id::text,true);
 BEGIN
  PERFORM public.commercial_save_store(other_id,'caribbean-grocery','Duplicate','',NULL,true);
  RAISE EXCEPTION 'duplicate slug accepted';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM public.commercial_save_store(v_account_id,'caribbean-grocery','Updated store','New description',NULL,false);
 IF EXISTS(SELECT 1 FROM public.commercial_public_store('caribbean-grocery')) THEN RAISE EXCEPTION 'unpublished store exposed'; END IF;
 BEGIN
  PERFORM public.commercial_save_store(v_account_id,'api','Reserved','',NULL,true);
  RAISE EXCEPTION 'reserved slug accepted';
 EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',agent_id::text,true);
 BEGIN
  PERFORM public.commercial_save_store(v_account_id,'agent-store','Agent','',NULL,true);
  RAISE EXCEPTION 'agent edit accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',outsider_id::text,true);
 BEGIN
  PERFORM public.commercial_save_store(v_account_id,'other-store','Other','',NULL,true);
  RAISE EXCEPTION 'cross-account edit accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 UPDATE public.commercial_accounts SET status='suspended' WHERE id=v_account_id;
 IF EXISTS(SELECT 1 FROM public.commercial_public_store('caribbean-grocery')) THEN RAISE EXCEPTION 'suspended store exposed'; END IF;
 IF has_table_privilege('authenticated','public.commercial_stores','UPDATE') THEN RAISE EXCEPTION 'direct write granted'; END IF;
END $test$;
ROLLBACK;
