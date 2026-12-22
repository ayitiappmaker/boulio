BEGIN;

INSERT INTO auth.users(id) VALUES
  ('f11a0000-0000-4000-8000-000000000001'),
  ('f11a0000-0000-4000-8000-000000000002'),
  ('f11a0000-0000-4000-8000-000000000003'),
  ('f11a0000-0000-4000-8000-000000000004'),
  ('f11a0000-0000-4000-8000-000000000005'),
  ('f11a0000-0000-4000-8000-000000000006');
INSERT INTO public.commercial_accounts(id, account_type, business_name, contact_email, status) VALUES
  ('f11b0000-0000-4000-8000-000000000001', 'operator', 'Test operator', 'operator@example.invalid', 'active'),
  ('f11b0000-0000-4000-8000-000000000002', 'operator', 'Other operator', 'other@example.invalid', 'active'),
  ('f11b0000-0000-4000-8000-000000000003', 'retailer', 'Test reseller', 'reseller@example.invalid', 'active');
INSERT INTO public.commercial_memberships(id, account_id, user_id, role, status, account_type) VALUES
  ('f11c0000-0000-4000-8000-000000000001', 'f11b0000-0000-4000-8000-000000000001', 'f11a0000-0000-4000-8000-000000000001', 'owner', 'active', 'operator'),
  ('f11c0000-0000-4000-8000-000000000002', 'f11b0000-0000-4000-8000-000000000003', 'f11a0000-0000-4000-8000-000000000002', 'owner', 'active', 'retailer'),
  ('f11c0000-0000-4000-8000-000000000003', 'f11b0000-0000-4000-8000-000000000001', 'f11a0000-0000-4000-8000-000000000003', 'agent', 'active', 'operator'),
  ('f11c0000-0000-4000-8000-000000000004', 'f11b0000-0000-4000-8000-000000000002', 'f11a0000-0000-4000-8000-000000000004', 'owner', 'active', 'operator'),
  ('f11c0000-0000-4000-8000-000000000005', 'f11b0000-0000-4000-8000-000000000001', 'f11a0000-0000-4000-8000-000000000005', 'agent', 'pending', 'operator'),
  ('f11c0000-0000-4000-8000-000000000006', 'f11b0000-0000-4000-8000-000000000001', 'f11a0000-0000-4000-8000-000000000006', 'agent', 'suspended', 'operator');
INSERT INTO public.commercial_agents(operator_account_id, membership_id, display_name, status) VALUES
  ('f11b0000-0000-4000-8000-000000000001', 'f11c0000-0000-4000-8000-000000000003', 'Active agent', 'active'),
  ('f11b0000-0000-4000-8000-000000000001', 'f11c0000-0000-4000-8000-000000000005', 'Pending agent', 'pending'),
  ('f11b0000-0000-4000-8000-000000000001', 'f11c0000-0000-4000-8000-000000000006', 'Suspended agent', 'suspended');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'f11a0000-0000-4000-8000-000000000001', true);
DO $test$ BEGIN
  IF NOT public.commercial_has_access('f11b0000-0000-4000-8000-000000000001', true) THEN RAISE EXCEPTION 'owner denied'; END IF;
  IF (SELECT count(*) FROM public.commercial_agents WHERE operator_account_id = 'f11b0000-0000-4000-8000-000000000001') <> 3 THEN RAISE EXCEPTION 'owner list incorrect'; END IF;
  IF (SELECT count(*) FROM public.commercial_agents WHERE status = 'active') <> 1 OR (SELECT count(*) FROM public.commercial_agents WHERE status = 'pending') <> 1 OR (SELECT count(*) FROM public.commercial_agents WHERE status = 'suspended') <> 1 THEN RAISE EXCEPTION 'status totals incorrect'; END IF;
  IF EXISTS (SELECT 1 FROM public.commercial_agents WHERE operator_account_id = 'f11b0000-0000-4000-8000-000000000002') THEN RAISE EXCEPTION 'cross-account rows exposed'; END IF;
END $test$;

SELECT set_config('request.jwt.claim.sub', 'f11a0000-0000-4000-8000-000000000002', true);
DO $test$ BEGIN
  IF public.commercial_has_access('f11b0000-0000-4000-8000-000000000001', true) OR EXISTS (SELECT 1 FROM public.commercial_agents) THEN RAISE EXCEPTION 'reseller access granted'; END IF;
END $test$;

SELECT set_config('request.jwt.claim.sub', 'f11a0000-0000-4000-8000-000000000003', true);
DO $test$ BEGIN
  IF public.commercial_has_access('f11b0000-0000-4000-8000-000000000001', true) THEN RAISE EXCEPTION 'agent owner access granted'; END IF;
  IF (SELECT count(*) FROM public.commercial_agents) <> 1 THEN RAISE EXCEPTION 'agent self-read changed'; END IF;
END $test$;

SELECT set_config('request.jwt.claim.sub', 'f11a0000-0000-4000-8000-000000000004', true);
DO $test$ BEGIN
  IF NOT public.commercial_has_access('f11b0000-0000-4000-8000-000000000002', true) THEN RAISE EXCEPTION 'empty operator denied'; END IF;
  IF EXISTS (SELECT 1 FROM public.commercial_agents) THEN RAISE EXCEPTION 'empty operator sees another account'; END IF;
  IF has_table_privilege('authenticated', 'public.commercial_agents', 'INSERT') OR has_table_privilege('authenticated', 'public.commercial_agents', 'UPDATE') THEN RAISE EXCEPTION 'direct agent write granted'; END IF;
END $test$;

ROLLBACK;
