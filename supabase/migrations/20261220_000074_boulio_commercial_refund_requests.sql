BEGIN;

CREATE TABLE public.commercial_refund_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES public.commercial_accounts(id),
 funding_id uuid NOT NULL REFERENCES public.commercial_credit_fundings(id),
 requested_by uuid NOT NULL REFERENCES auth.users(id),
 requested_cents bigint NOT NULL CHECK (requested_cents > 0),
 refunded_before_cents bigint NOT NULL DEFAULT 0 CHECK (refunded_before_cents >= 0),
 reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 10 AND 1000),
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
 decision_by uuid REFERENCES auth.users(id),
 decision_note text,
 decided_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((status = 'pending' AND decision_by IS NULL AND decided_at IS NULL) OR
        (status <> 'pending' AND decision_by IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX commercial_refund_requests_account_idx ON public.commercial_refund_requests(account_id,created_at DESC);
CREATE UNIQUE INDEX commercial_refund_requests_one_outstanding ON public.commercial_refund_requests(funding_id) WHERE status IN ('pending','approved');
ALTER TABLE public.commercial_refund_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_refund_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.commercial_refund_requests TO service_role;

CREATE TABLE public.commercial_refund_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 request_id uuid NOT NULL REFERENCES public.commercial_refund_requests(id),
 admin_user_id uuid NOT NULL REFERENCES auth.users(id),
 decision text NOT NULL CHECK (decision IN ('approved','rejected')),
 note text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.commercial_refund_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_refund_decisions FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.commercial_request_funding_refund(p_account_id uuid,p_funding_id uuid,p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_funding public.commercial_credit_fundings%ROWTYPE; v_remaining bigint; v_id uuid;
BEGIN
 IF auth.uid() IS NULL OR public.commercial_has_access(p_account_id,true) IS NOT TRUE THEN RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'; END IF;
 IF p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 10 AND 1000 THEN RAISE EXCEPTION 'INVALID_REFUND_REASON'; END IF;
 SELECT * INTO v_funding FROM public.commercial_credit_fundings WHERE id=p_funding_id AND account_id=p_account_id AND status='credited' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'FUNDING_NOT_REFUNDABLE'; END IF;
 IF EXISTS (SELECT 1 FROM public.commercial_funding_disputes WHERE funding_id=p_funding_id AND (status='open' OR reconciliation_status='pending')) THEN RAISE EXCEPTION 'FUNDING_DISPUTE_RESTRICTED'; END IF;
 SELECT v_funding.credit_cents-COALESCE(sum(amount_cents),0) INTO v_remaining FROM public.commercial_funding_refunds WHERE funding_id=p_funding_id;
 IF v_remaining <= 0 THEN RAISE EXCEPTION 'FUNDING_ALREADY_REFUNDED'; END IF;
 INSERT INTO public.commercial_refund_requests(account_id,funding_id,requested_by,requested_cents,refunded_before_cents,reason)
 VALUES(p_account_id,p_funding_id,auth.uid(),v_remaining,v_funding.credit_cents-v_remaining,btrim(p_reason)) RETURNING id INTO v_id;
 RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.commercial_request_funding_refund(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commercial_request_funding_refund(uuid,uuid,text) TO authenticated;

CREATE FUNCTION public.commercial_list_refund_requests(p_account_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF auth.uid() IS NULL OR public.commercial_has_access(p_account_id,true) IS NOT TRUE THEN RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'; END IF;
 RETURN jsonb_build_object(
  'fundings',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',f.id,'credit_cents',f.credit_cents,'remaining_cents',f.credit_cents-COALESCE((SELECT sum(r.amount_cents) FROM public.commercial_funding_refunds r WHERE r.funding_id=f.id),0),'created_at',f.created_at) ORDER BY f.created_at DESC)
   FROM (SELECT id,credit_cents,created_at FROM public.commercial_credit_fundings WHERE account_id=p_account_id AND status='credited' ORDER BY created_at DESC LIMIT 25) f),'[]'::jsonb),
  'requests',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'funding_id',r.funding_id,'requested_cents',r.requested_cents,'reason',r.reason,'status',r.status,'decision_note',r.decision_note,'created_at',r.created_at,'reconciliation_status',CASE WHEN r.status='approved' AND COALESCE((SELECT sum(x.amount_cents) FROM public.commercial_funding_refunds x WHERE x.funding_id=r.funding_id),0)-r.refunded_before_cents>=r.requested_cents THEN 'reconciled' ELSE 'not_reconciled' END) ORDER BY r.created_at DESC)
   FROM (SELECT * FROM public.commercial_refund_requests WHERE account_id=p_account_id ORDER BY created_at DESC LIMIT 25) r),'[]'::jsonb)
 );
END; $$;
REVOKE ALL ON FUNCTION public.commercial_list_refund_requests(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commercial_list_refund_requests(uuid) TO authenticated;

CREATE FUNCTION public.commercial_decide_refund_request(p_request_id uuid,p_admin_user_id uuid,p_decision text,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_request public.commercial_refund_requests%ROWTYPE; v_funding public.commercial_credit_fundings%ROWTYPE; v_remaining bigint;
BEGIN
 IF p_decision NOT IN ('approved','rejected') OR p_note IS NULL OR char_length(btrim(p_note)) NOT BETWEEN 5 AND 1000 THEN RAISE EXCEPTION 'INVALID_REFUND_DECISION'; END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_admin_user_id) THEN RAISE EXCEPTION 'INVALID_ADMIN_USER'; END IF;
 SELECT * INTO v_request FROM public.commercial_refund_requests WHERE id=p_request_id FOR UPDATE;
 IF NOT FOUND OR v_request.status <> 'pending' THEN RAISE EXCEPTION 'REFUND_REQUEST_NOT_PENDING'; END IF;
 SELECT * INTO v_funding FROM public.commercial_credit_fundings WHERE id=v_request.funding_id FOR UPDATE;
 IF p_decision='approved' THEN
  SELECT v_funding.credit_cents-COALESCE(sum(amount_cents),0) INTO v_remaining FROM public.commercial_funding_refunds WHERE funding_id=v_funding.id;
  IF v_funding.status <> 'credited' OR v_remaining < v_request.requested_cents OR EXISTS(SELECT 1 FROM public.commercial_funding_disputes WHERE funding_id=v_funding.id AND (status='open' OR reconciliation_status='pending')) THEN RAISE EXCEPTION 'FUNDING_NOT_REFUNDABLE'; END IF;
 END IF;
 UPDATE public.commercial_refund_requests SET status=p_decision,decision_by=p_admin_user_id,decision_note=btrim(p_note),decided_at=now() WHERE id=p_request_id;
 INSERT INTO public.commercial_refund_decisions(request_id,admin_user_id,decision,note) VALUES(p_request_id,p_admin_user_id,p_decision,btrim(p_note));
 RETURN jsonb_build_object('id',p_request_id,'status',p_decision,'requested_cents',v_request.requested_cents);
END; $$;
REVOKE ALL ON FUNCTION public.commercial_decide_refund_request(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.commercial_decide_refund_request(uuid,uuid,text,text) TO service_role;
COMMIT;
