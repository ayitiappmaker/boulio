BEGIN;
DO $test$
DECLARE
 v_owner uuid := gen_random_uuid(); v_other_owner uuid := gen_random_uuid(); v_agent uuid := gen_random_uuid();
 v_account uuid; v_other_account uuid; v_store uuid; v_product uuid; v_other_product uuid;
BEGIN
 IF current_database() <> 'b2b_clean_validation' THEN RAISE EXCEPTION 'dedicated BS02 test database required'; END IF;
 INSERT INTO auth.users(id) VALUES(v_owner),(v_other_owner),(v_agent);
 INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status) VALUES
 ('operator','BS02 owner','owner@example.invalid','active') RETURNING id INTO v_account;
 INSERT INTO public.commercial_accounts(account_type,business_name,contact_email,status) VALUES
 ('operator','BS02 other','other@example.invalid','active') RETURNING id INTO v_other_account;
 INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type) VALUES
 (v_account,v_owner,'owner','active','operator'),(v_account,v_agent,'agent','active','operator'),(v_other_account,v_other_owner,'owner','active','operator');
 PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
 BEGIN
  PERFORM public.commercial_create_store_product(v_account,'Before store','','Food',100,NULL,1,false);
  RAISE EXCEPTION 'product allowed without store';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM public.commercial_save_store(v_account,'bs02-owner','BS02 Owner','',NULL,false);
 PERFORM set_config('request.jwt.claim.sub',v_other_owner::text,true);
 PERFORM public.commercial_save_store(v_other_account,'bs02-other','BS02 Other','',NULL,true);
 v_other_product := public.commercial_create_store_product(v_other_account,'Other product','','Food',100,NULL,3,true);
 PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
 v_product := public.commercial_create_store_product(v_account,'Rice','Fresh rice','Food',250,'https://example.invalid/rice.jpg',4,false);
 IF (SELECT currency FROM public.commercial_store_products WHERE id=v_product) <> (SELECT currency FROM public.commercial_accounts WHERE id=v_account) THEN RAISE EXCEPTION 'currency not inherited'; END IF;
 PERFORM public.commercial_update_store_product(v_account,v_product,'Rice bag','White rice','Groceries',275,NULL,6);
 IF (SELECT price_cents FROM public.commercial_store_products WHERE id=v_product)<>275 THEN RAISE EXCEPTION 'owner update failed'; END IF;
 IF (SELECT count(*) FROM public.commercial_list_store_products(v_account,'Rice',40,0))<>1 THEN RAISE EXCEPTION 'owner list failed'; END IF;
 IF EXISTS(SELECT 1 FROM public.commercial_public_store_products('bs02-owner',40,0)) THEN RAISE EXCEPTION 'unpublished store exposed'; END IF;
 PERFORM public.commercial_save_store(v_account,'bs02-owner','BS02 Owner','',NULL,true);
 IF EXISTS(SELECT 1 FROM public.commercial_public_store_products('bs02-owner',40,0)) THEN RAISE EXCEPTION 'inactive product exposed'; END IF;
 PERFORM public.commercial_set_store_product_active(v_account,v_product,true);
 IF (SELECT count(*) FROM public.commercial_public_store_products('bs02-owner',40,0))<>1 THEN RAISE EXCEPTION 'active stocked product hidden'; END IF;
 BEGIN PERFORM public.commercial_public_store_products('bs02-owner',101,0); RAISE EXCEPTION 'unbounded public page accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 IF (SELECT count(*) FROM public.commercial_public_store_products('bs02-owner',40,0) p WHERE p.id=v_other_product)<>0 THEN RAISE EXCEPTION 'cross-store product exposed'; END IF;
 IF (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='commercial_store_products' AND column_name='store_id')<>1 THEN RAISE EXCEPTION 'fixture invalid'; END IF;
 IF (SELECT count(*) FROM pg_get_function_result('public.commercial_public_store_products(text,integer,integer)'::regprocedure) AS r WHERE r::text LIKE '%stock_quantity%' OR r::text LIKE '%store_id%')<>0 THEN RAISE EXCEPTION 'private public RPC field'; END IF;
 PERFORM public.commercial_update_store_product(v_account,v_product,'Rice bag','','Groceries',275,NULL,0);
 IF EXISTS(SELECT 1 FROM public.commercial_public_store_products('bs02-owner',40,0)) THEN RAISE EXCEPTION 'out-of-stock product exposed'; END IF;
 BEGIN PERFORM public.commercial_create_store_product(v_account,'Bad','','Food',0,NULL,1,false); RAISE EXCEPTION 'zero price accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN PERFORM public.commercial_create_store_product(v_account,'Bad','','Food',100,NULL,-1,false); RAISE EXCEPTION 'negative inventory accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN PERFORM public.commercial_create_store_product(v_account,'Bad','','Food',100,'http://example.invalid/x',1,false); RAISE EXCEPTION 'HTTP image accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 SELECT id INTO v_store FROM public.commercial_stores WHERE account_id=v_account;
 BEGIN INSERT INTO public.commercial_store_products(store_id,name,category,price_cents,currency,stock_quantity) VALUES(v_store,'Bad currency','Food',100,'EUR',1); RAISE EXCEPTION 'currency override accepted'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN PERFORM public.commercial_update_store_product(v_account,v_other_product,'Other','','Food',100,NULL,1); RAISE EXCEPTION 'cross-store update accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.commercial_set_store_product_active(v_account,v_other_product,false); RAISE EXCEPTION 'cross-store activation accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',v_agent::text,true);
 BEGIN PERFORM public.commercial_list_store_products(v_account,'',40,0); RAISE EXCEPTION 'agent list accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.commercial_create_store_product(v_account,'Agent','','Food',100,NULL,1,false); RAISE EXCEPTION 'agent create accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.commercial_update_store_product(v_account,v_product,'Agent','','Food',100,NULL,1); RAISE EXCEPTION 'agent update accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.commercial_set_store_product_active(v_account,v_product,true); RAISE EXCEPTION 'agent activation accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
 UPDATE public.commercial_accounts SET status='suspended' WHERE id=v_account;
 IF EXISTS(SELECT 1 FROM public.commercial_public_store_products('bs02-owner',40,0)) THEN RAISE EXCEPTION 'suspended store exposed'; END IF;
 BEGIN PERFORM public.commercial_create_store_product(v_account,'Suspended','','Food',100,NULL,1,false); RAISE EXCEPTION 'suspended owner accepted'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF has_table_privilege('anon','public.commercial_store_products','SELECT') OR has_table_privilege('authenticated','public.commercial_store_products','INSERT') THEN RAISE EXCEPTION 'direct product privilege granted'; END IF;
 IF has_function_privilege('anon','public.commercial_create_store_product(uuid,text,text,text,integer,text,integer,boolean)','EXECUTE') THEN RAISE EXCEPTION 'anonymous product mutation granted'; END IF;
 RAISE NOTICE 'BS02 product authorization, visibility, validation and field tests passed';
END $test$;
ROLLBACK;
