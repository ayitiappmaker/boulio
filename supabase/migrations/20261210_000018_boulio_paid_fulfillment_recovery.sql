-- Recover a paid order after supplier fulfillment failed, without a second payment.
--
-- check_status may reconcile a failed paid order that still has its supplier
-- reference. A new supplier request is a separate atomic claim. It cannot
-- run unless the caller already proved, outside this function, that DT One
-- did not accept the previous request or terminally rejected it.
--
-- The claim does not change payment_status, Stripe ids, amounts, or the
-- order id. Passing the same reference keeps the original supplier reference.
-- A rejected transaction needs a new external id because DT One refuses to
-- reuse one (error 1007001); the previous reference stays in the audit log.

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

  return query
  update public.topup_orders o
  set
    supplier_status = 'processing',
    status = 'processing',
    supplier_reference = p_next_supplier_reference,
    updated_at = now()
  where o.id = p_order_id
    and o.payment_status = 'paid'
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

create or replace function public.finalize_topup_fulfillment(
  p_order_id uuid,
  p_supplier_status text,
  p_status text,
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
  if p_supplier_status not in ('successful', 'pending', 'failed') then
    raise exception 'invalid supplier_status for finalize_topup_fulfillment: %', p_supplier_status;
  end if;

  if p_status not in ('processing', 'completed', 'failed') then
    raise exception 'invalid status for finalize_topup_fulfillment: %', p_status;
  end if;

  return query
  update public.topup_orders o
  set
    supplier_status = p_supplier_status,
    status = p_status,
    supplier_reference = o.supplier_reference,
    updated_at = now()
  where o.id = p_order_id
    and (
      o.supplier_status in ('processing', 'pending')
      or (
        o.supplier_status = 'failed'
        and o.payment_status = 'paid'
        and o.supplier_reference is not null
      )
    )
    and (
      p_supplier_reference is null
      or o.supplier_reference is not distinct from p_supplier_reference
    )
    and o.supplier_status <> 'successful'
    and o.status <> 'completed'
  returning
    o.id, o.product_id, o.carrier, o.product_type, o.product_name, o.recipient_phone,
    o.amount_usd, o.service_fee_usd, o.total_usd, o.status, o.payment_status,
    o.supplier_status, o.supplier_reference;
end;
$$;

revoke all on function public.finalize_topup_fulfillment(uuid, text, text, text) from public;
grant execute on function public.finalize_topup_fulfillment(uuid, text, text, text) to service_role;
