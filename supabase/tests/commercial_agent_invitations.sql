BEGIN;
DO $test$
DECLARE
  v_owner uuid := gen_random_uuid();
  v_agent uuid := gen_random_uuid();
  v_wrong uuid := gen_random_uuid();
  v_reseller uuid := gen_random_uuid();
  v_operator uuid := gen_random_uuid();
  v_retailer uuid := gen_random_uuid();
  v_invitation uuid;
  v_expired uuid;
BEGIN
  IF current_database() = 'boulio_sandbox' THEN RAISE EXCEPTION 'isolated database required'; END IF;
  INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
    (v_owner,'h11-owner@example.invalid',now()),
    (v_agent,'h11-agent@example.invalid',now()),
    (v_wrong,'h11-wrong@example.invalid',now()),
    (v_reseller,'h11-reseller@example.invalid',now());
  INSERT INTO public.commercial_accounts(id,account_type,business_name,contact_email,status) VALUES
    (v_operator,'operator','H11 operator','h11-owner@example.invalid','active'),
    (v_retailer,'retailer','H11 reseller','h11-reseller@example.invalid','active');
  INSERT INTO public.commercial_memberships(account_id,user_id,role,status,account_type) VALUES
    (v_operator,v_owner,'owner','active','operator'),
    (v_retailer,v_reseller,'owner','active','retailer');

  BEGIN
    PERFORM public.commercial_create_agent_invitation(v_reseller,v_retailer,'h11-agent@example.invalid','Agent',repeat('a',64));
    RAISE EXCEPTION 'reseller invited agent';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.commercial_create_agent_invitation(v_wrong,v_operator,'h11-agent@example.invalid','Agent',repeat('a',64));
    RAISE EXCEPTION 'unrelated user invited agent';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  v_invitation := public.commercial_create_agent_invitation(v_owner,v_operator,' H11-AGENT@EXAMPLE.INVALID ','Agent One',repeat('a',64));
  IF (SELECT recipient_email FROM public.commercial_agent_invitations WHERE id=v_invitation) <> 'h11-agent@example.invalid' THEN
    RAISE EXCEPTION 'email not normalized';
  END IF;
  BEGIN
    PERFORM public.commercial_create_agent_invitation(v_owner,v_operator,'h11-agent@example.invalid','Duplicate',repeat('b',64));
    RAISE EXCEPTION 'duplicate invite accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  PERFORM public.commercial_set_agent_invitation_delivery(v_invitation,'sent');
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
  IF (public.commercial_list_agent_invitations(v_operator)->>'pending_count')::int <> 1 THEN
    RAISE EXCEPTION 'outstanding invitation count incorrect';
  END IF;
  BEGIN
    PERFORM public.commercial_list_agent_invitations(v_retailer);
    RAISE EXCEPTION 'cross-account invitation list exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.commercial_accept_agent_invitation(v_wrong,repeat('a',64));
    RAISE EXCEPTION 'wrong email accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.commercial_accept_agent_invitation(v_agent,repeat('a',64)) <> v_operator THEN
    RAISE EXCEPTION 'valid invitation rejected';
  END IF;
  IF (SELECT count(*) FROM public.commercial_memberships WHERE account_id=v_operator AND user_id=v_agent AND role='agent' AND status='pending') <> 1
     OR (SELECT count(*) FROM public.commercial_agents WHERE operator_account_id=v_operator AND status='pending') <> 1 THEN
    RAISE EXCEPTION 'pending agent not created exactly once';
  END IF;
  IF (public.commercial_list_agent_invitations(v_operator)->>'pending_count')::int <> 0 THEN
    RAISE EXCEPTION 'accepted invitation double-counted';
  END IF;
  BEGIN
    PERFORM public.commercial_accept_agent_invitation(v_agent,repeat('a',64));
    RAISE EXCEPTION 'replay accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (SELECT count(*) FROM public.commercial_memberships WHERE account_id=v_operator AND user_id=v_agent) <> 1 THEN
    RAISE EXCEPTION 'duplicate membership';
  END IF;

  v_expired := public.commercial_create_agent_invitation(v_owner,v_operator,'h11-wrong@example.invalid','Expired',repeat('c',64));
  PERFORM public.commercial_set_agent_invitation_delivery(v_expired,'sent');
  UPDATE public.commercial_agent_invitations SET expires_at=now()-interval '1 minute' WHERE id=v_expired;
  BEGIN
    PERFORM public.commercial_accept_agent_invitation(v_wrong,repeat('c',64));
    RAISE EXCEPTION 'expired invite accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Failed delivery must not permit acceptance.
  v_invitation := public.commercial_create_agent_invitation(
    v_owner, v_operator, 'h11-wrong@example.invalid',
    'Recovery Agent', repeat('e',64)
  );

  PERFORM public.commercial_set_agent_invitation_delivery(
    v_invitation, 'failed'
  );

  BEGIN
    PERFORM public.commercial_accept_agent_invitation(
      v_wrong, repeat('e',64)
    );
    RAISE EXCEPTION 'failed invitation accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  RAISE NOTICE 'PASS: Failed invitation rejected';

  -- Interrupted delivery must permit verified recipient acceptance.
  v_invitation := public.commercial_create_agent_invitation(
    v_owner, v_operator, 'h11-wrong@example.invalid',
    'Recovery Agent', repeat('f',64)
  );

  IF public.commercial_accept_agent_invitation(
    v_wrong, repeat('f',64)
  ) IS DISTINCT FROM v_operator THEN
    RAISE EXCEPTION 'interrupted delivery recovery failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.commercial_agent_invitations
    WHERE id = v_invitation
      AND delivery_status = 'accepted'
      AND consumed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'recovered invitation not consumed';
  END IF;

  RAISE NOTICE 'PASS: Interrupted delivery recovered';

  UPDATE public.commercial_memberships SET status='suspended' WHERE account_id=v_operator AND user_id=v_owner;
  BEGIN
    PERFORM public.commercial_create_agent_invitation(v_owner,v_operator,'new@example.invalid','New',repeat('d',64));
    RAISE EXCEPTION 'suspended owner invited agent';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF has_function_privilege('authenticated','public.commercial_create_agent_invitation(uuid,uuid,text,text,text)','EXECUTE')
     OR has_table_privilege('authenticated','public.commercial_agent_invitations','SELECT') THEN
    RAISE EXCEPTION 'client invitation privilege exposed';
  END IF;
  RAISE NOTICE 'H11 invitation authorization and atomic acceptance passed';
END $test$;
ROLLBACK;
