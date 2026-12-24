BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_list_refund_requests(p_account_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF auth.uid() IS NULL OR public.commercial_has_access(p_account_id,true) IS NOT TRUE THEN RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED'; END IF;
 RETURN jsonb_build_object(
  'fundings',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',f.id,'credit_cents',f.credit_cents,'remaining_cents',f.credit_cents-COALESCE((SELECT sum(r.amount_cents) FROM public.commercial_funding_refunds r WHERE r.funding_id=f.id),0),'created_at',f.created_at) ORDER BY f.created_at DESC)
   FROM (SELECT id,credit_cents,created_at FROM public.commercial_credit_fundings WHERE account_id=p_account_id AND status='credited' ORDER BY created_at DESC LIMIT 25) f),'[]'::jsonb),
  'requests',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'funding_id',r.funding_id,'requested_cents',r.requested_cents,'reason',r.reason,'status',r.status,'decision_note',r.decision_note,'created_at',r.created_at,'refunded_cents',LEAST(r.requested_cents,GREATEST(0,COALESCE((SELECT sum(x.amount_cents) FROM public.commercial_funding_refunds x WHERE x.funding_id=r.funding_id),0)-r.refunded_before_cents)),
    'remaining_cents',r.requested_cents-(LEAST(r.requested_cents,GREATEST(0,COALESCE((SELECT sum(x.amount_cents) FROM public.commercial_funding_refunds x WHERE x.funding_id=r.funding_id),0)-r.refunded_before_cents))),
    'reconciliation_status',CASE
      WHEN r.status='approved' AND (LEAST(r.requested_cents,GREATEST(0,COALESCE((SELECT sum(x.amount_cents) FROM public.commercial_funding_refunds x WHERE x.funding_id=r.funding_id),0)-r.refunded_before_cents)))>=r.requested_cents THEN 'reconciled'
      WHEN r.status='approved' AND (LEAST(r.requested_cents,GREATEST(0,COALESCE((SELECT sum(x.amount_cents) FROM public.commercial_funding_refunds x WHERE x.funding_id=r.funding_id),0)-r.refunded_before_cents)))>0 THEN 'partially_reconciled'
      ELSE 'not_reconciled'
    END) ORDER BY r.created_at DESC)
   FROM (SELECT * FROM public.commercial_refund_requests WHERE account_id=p_account_id ORDER BY created_at DESC LIMIT 25) r),'[]'::jsonb)
 );
END; $$;

COMMIT;
