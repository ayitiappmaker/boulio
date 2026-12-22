BEGIN;

DO $test$
DECLARE
    v_owner uuid := gen_random_uuid();
    v_agent_user uuid := gen_random_uuid();
    v_other_owner uuid := gen_random_uuid();
    v_operator uuid := gen_random_uuid();
    v_other_operator uuid := gen_random_uuid();
    v_membership uuid;
    v_agent uuid;
BEGIN
    IF current_database() <> 'b2b_h11_invite' THEN
        RAISE EXCEPTION 'isolated H11 database required';
    END IF;

    INSERT INTO auth.users(id,email,email_confirmed_at)
    VALUES
        (v_owner,'lifecycle-owner@example.invalid',now()),
        (v_agent_user,'lifecycle-agent@example.invalid',now()),
        (v_other_owner,'lifecycle-other@example.invalid',now());

    INSERT INTO public.commercial_accounts(
        id,account_type,business_name,contact_email,status
    ) VALUES
        (v_operator,'operator','Lifecycle Operator',
         'lifecycle-owner@example.invalid','active'),
        (v_other_operator,'operator','Other Operator',
         'lifecycle-other@example.invalid','active');

    INSERT INTO public.commercial_memberships(
        account_id,user_id,role,status,account_type
    ) VALUES
        (v_operator,v_owner,'owner','active','operator'),
        (v_other_operator,v_other_owner,'owner','active','operator');

    INSERT INTO public.commercial_memberships(
        account_id,user_id,role,status,account_type
    ) VALUES (
        v_operator,v_agent_user,'agent','pending','operator'
    ) RETURNING id INTO v_membership;

    INSERT INTO public.commercial_agents(
        operator_account_id,membership_id,display_name,status
    ) VALUES (
        v_operator,v_membership,'Lifecycle Agent','pending'
    ) RETURNING id INTO v_agent;

    -- Pending agents must not have access.
    PERFORM set_config('request.jwt.claim.sub',v_agent_user::text,true);
    SET LOCAL ROLE authenticated;

    IF public.commercial_has_access(v_operator,false)
       IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'pending agent has access';
    END IF;

    BEGIN
        PERFORM public.commercial_set_agent_status(
            v_operator,v_agent,'active'
        );
        RAISE EXCEPTION 'self-activation permitted';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    RAISE NOTICE 'PASS: Pending access and self-activation denied';

    -- Cross-operator modification.
    PERFORM set_config('request.jwt.claim.sub',v_other_owner::text,true);

    BEGIN
        PERFORM public.commercial_set_agent_status(
            v_operator,v_agent,'active'
        );
        RAISE EXCEPTION 'cross-operator activation permitted';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    BEGIN
        PERFORM public.commercial_set_agent_status(
            v_other_operator,v_agent,'active'
        );
        RAISE EXCEPTION 'foreign agent modification permitted';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    RAISE NOTICE 'PASS: Tenant isolation';

    -- Owner authorization and invalid transitions.
    PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);

    BEGIN
        PERFORM public.commercial_set_agent_status(
            v_operator,v_agent,'suspended'
        );
        RAISE EXCEPTION 'pending suspension permitted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;

    BEGIN
        PERFORM public.commercial_set_agent_status(
            v_operator,v_agent,'pending'
        );
        RAISE EXCEPTION 'invalid status permitted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;

    RAISE NOTICE 'PASS: Invalid transitions rejected';

    -- Activate.
    IF public.commercial_set_agent_status(
        v_operator,v_agent,'active'
    ) IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'activation failed';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_memberships
        WHERE id=v_membership AND status='active'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_agents
        WHERE id=v_agent AND status='active'
    ) THEN
        RAISE EXCEPTION 'activation state mismatch';
    END IF;

    RAISE NOTICE 'PASS: Activation and status synchronization';

    -- Idempotent activation.
    IF public.commercial_set_agent_status(
        v_operator,v_agent,'active'
    ) IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'idempotent activation failed';
    END IF;

    RAISE NOTICE 'PASS: Idempotent activation';

    -- Active agent access.
    PERFORM set_config('request.jwt.claim.sub',v_agent_user::text,true);

    IF public.commercial_has_access(v_operator,false)
       IS DISTINCT FROM true
       OR public.commercial_has_access(v_operator,true)
       IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'incorrect active agent access';
    END IF;

    RAISE NOTICE 'PASS: Active agent access without owner privileges';

    -- Suspend.
    PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);

    IF public.commercial_set_agent_status(
        v_operator,v_agent,'suspended'
    ) IS DISTINCT FROM 'suspended' THEN
        RAISE EXCEPTION 'suspension failed';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.commercial_memberships
        WHERE id=v_membership AND status='suspended'
    ) OR NOT EXISTS (
        SELECT 1 FROM public.commercial_agents
        WHERE id=v_agent AND status='suspended'
    ) THEN
        RAISE EXCEPTION 'suspension state mismatch';
    END IF;

    IF public.commercial_set_agent_status(
        v_operator,v_agent,'suspended'
    ) IS DISTINCT FROM 'suspended' THEN
        RAISE EXCEPTION 'idempotent suspension failed';
    END IF;

    RAISE NOTICE 'PASS: Suspension and status synchronization';

    PERFORM set_config('request.jwt.claim.sub',v_agent_user::text,true);

    IF public.commercial_has_access(v_operator,false)
       IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'suspended agent retains access';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.commercial_accounts
        WHERE id=v_operator
    ) THEN
        RAISE EXCEPTION 'suspended agent retains account visibility';
    END IF;

    RAISE NOTICE 'PASS: Suspended agent access revoked';

    -- Reactivate.
    PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);

    IF public.commercial_set_agent_status(
        v_operator,v_agent,'active'
    ) IS DISTINCT FROM 'active' THEN
        RAISE EXCEPTION 'reactivation failed';
    END IF;

    PERFORM set_config('request.jwt.claim.sub',v_agent_user::text,true);

    IF public.commercial_has_access(v_operator,false)
       IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'reactivation did not restore access';
    END IF;

    RAISE NOTICE 'PASS: Reactivation restores access';

    -- Anonymous execution denied.
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub','',true);
    SET LOCAL ROLE anon;

    BEGIN
        PERFORM public.commercial_set_agent_status(
            v_operator,v_agent,'suspended'
        );
        RAISE EXCEPTION 'anonymous modification permitted';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    RAISE NOTICE 'PASS: Anonymous modification denied';

    -- Deliberately inconsistent fixture.
    RESET ROLE;

    UPDATE public.commercial_memberships
    SET status='suspended'
    WHERE id=v_membership;

    PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
    SET LOCAL ROLE authenticated;

    BEGIN
        PERFORM public.commercial_set_agent_status(
            v_operator,v_agent,'active'
        );
        RAISE EXCEPTION 'inconsistent state accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;

    RAISE NOTICE 'PASS: Inconsistent state rejected';

    RESET ROLE;

    IF has_table_privilege(
        'authenticated','public.commercial_agents','UPDATE'
    ) OR has_table_privilege(
        'authenticated','public.commercial_memberships','UPDATE'
    ) OR has_function_privilege(
        'anon',
        'public.commercial_set_agent_status(uuid,uuid,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'unauthorized mutation privilege exposed';
    END IF;

    RAISE NOTICE 'PASS: Direct mutation privileges restricted';
    RAISE NOTICE 'H11_LIFECYCLE_REGRESSION=PASS';
END $test$;

ROLLBACK;
