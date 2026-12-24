BEGIN;

create or replace function public.claim_topup_fulfillment(
  p_order_id uuid,
  p_supplier_reference text
)
returns table (
  id uuid,
  product_id uuid,
  carrier text,
  product_type text,
  product_name text,
  recipient_phone text,
  amount_usd numeric,
  service_fee_usd numeric,
  total_usd numeric,
  status text,
  payment_status text,
  supplier_status text,
  supplier_reference text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1
  from public.topup_orders as o
  where o.id = p_order_id
  for update;

  return query
  update public.topup_orders o
  set
    supplier_status = 'processing',
    status = case when o.status = 'paid' then 'processing' else o.status end,
    supplier_reference = p_supplier_reference,
    updated_at = now()
  where o.id = p_order_id
    and o.payment_status = 'paid'
    and coalesce(o.refunded_amount_usd, 0) = 0
    and not exists (
      select 1
      from public.topup_refund_executions r
      where r.order_id = o.id
        and r.execution_status not in ('reconciled', 'failed')
    )
    and o.supplier_status = 'not_sent'
    and o.supplier_reference is null
    and o.status <> 'completed'
  returning
    o.id, o.product_id, o.carrier, o.product_type, o.product_name, o.recipient_phone,
    o.amount_usd, o.service_fee_usd, o.total_usd, o.status, o.payment_status,
    o.supplier_status, o.supplier_reference;
end;
$$;

revoke all on function public.claim_topup_fulfillment(uuid, text) from public;
grant execute on function public.claim_topup_fulfillment(uuid, text) to service_role;

-- Block recovery claims after any refund.
create or replace function public.recover_topup_fulfillment(
  p_order_id uuid,
  p_expected_supplier_reference text,
  p_next_supplier_reference text
)
returns table (
  id uuid,
  product_id uuid,
  carrier text,
  product_type text,
  product_name text,
  recipient_phone text,
  amount_usd numeric,
  service_fee_usd numeric,
  total_usd numeric,
  status text,
  payment_status text,
  supplier_status text,
  supplier_reference text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_expected_supplier_reference is null or btrim(p_expected_supplier_reference) = '' then
    return;
  end if;

  if p_next_supplier_reference is null or btrim(p_next_supplier_reference) = '' then
    return;
  end if;

  perform 1
  from public.topup_orders as o
  where o.id = p_order_id
  for update;

  return query
  update public.topup_orders o
  set
    supplier_status = 'processing',
    status = 'processing',
    supplier_reference = p_next_supplier_reference,
    updated_at = now()
  where o.id = p_order_id
    and o.payment_status = 'paid'
    and coalesce(o.refunded_amount_usd, 0) = 0
    and not exists (
      select 1
      from public.topup_refund_executions r
      where r.order_id = o.id
        and r.execution_status not in ('reconciled', 'failed')
    )
    and o.status in ('failed', 'processing')
    and o.status <> 'completed'
    and o.supplier_status in ('failed', 'pending')
    and o.supplier_status <> 'successful'
    and o.supplier_reference = p_expected_supplier_reference
  returning
    o.id, o.product_id, o.carrier, o.product_type, o.product_name, o.recipient_phone,
    o.amount_usd, o.service_fee_usd, o.total_usd, o.status, o.payment_status,
    o.supplier_status, o.supplier_reference;
end;
$$;

revoke all on function public.recover_topup_fulfillment(uuid, text, text) from public;
grant execute on function public.recover_topup_fulfillment(uuid, text, text) to service_role;

COMMIT;
