import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';
import { orderErrorCode } from '@/lib/orderErrors';
import type { TopUpCarrier } from '@/lib/types';

export { orderErrorCode } from '@/lib/orderErrors';

export type TopUpOrderStatus =
  | 'draft'
  | 'pending_payment'
  | 'paid'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'refunded'
  | 'cancelled';

export type TopUpPaymentStatus = 'unpaid' | 'pending' | 'paid' | 'failed' | 'refunded';
export type TopUpSupplierStatus = 'not_sent' | 'pending' | 'processing' | 'successful' | 'failed';

export type TopUpOrderRecord = {
  id: string;
  productId: string | null;
  carrier: TopUpCarrier;
  productType: 'airtime' | 'data';
  productName: string;
  recipientPhone: string;
  recipientName: string | null;
  amountUsd: number;
  serviceFeeUsd: number;
  totalUsd: number;
  refundedAmountUsd: number;
  status: TopUpOrderStatus;
  paymentStatus: TopUpPaymentStatus;
  supplierStatus: TopUpSupplierStatus;
  supplierReference: string | null;
  senderPhone: string | null;
  senderEmail: string | null;
  senderPhoneVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string | null;
};

export type CreatePendingTopUpOrderInput = {
  productId: string;
  recipientPhone: string;
  recipientName?: string | null;
  senderPhone: string;
  senderEmail?: string | null;
  carrierConfirmed?: boolean;
};

type TopUpOrderRow = {
  id: string;
  product_id: string | null;
  carrier: TopUpCarrier;
  product_type: 'airtime' | 'data';
  product_name: string;
  recipient_phone: string;
  recipient_name: string | null;
  amount_usd: number | string;
  service_fee_usd: number | string;
  total_usd: number | string;
  refunded_amount_usd?: number | string | null;
  status: TopUpOrderStatus;
  payment_status: TopUpPaymentStatus;
  supplier_status: TopUpSupplierStatus;
  supplier_reference: string | null;
  sender_phone: string | null;
  sender_email: string | null;
  sender_phone_verified_at: string | null;
  created_at: string;
  updated_at: string | null;
};

export async function createPendingTopUpOrder(
  input: CreatePendingTopUpOrderInput
): Promise<TopUpOrderRecord> {
  const session = await getCurrentSession();
  if (!session?.user?.id) {
    throw new Error('GUEST_SESSION_UNAVAILABLE');
  }

  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  const { data, error } = await supabase.rpc('create_topup_order', {
    p_product_id: input.productId,
    p_recipient_phone: input.recipientPhone,
    p_recipient_name: input.recipientName?.trim() || null,
    p_sender_phone: input.senderPhone,
    p_sender_email: input.senderEmail ?? null,
    p_carrier_confirmed: input.carrierConfirmed === true,
  });

  if (error) {
    throw new Error(orderErrorCode(error.message));
  }

  return mapTopUpOrderRow(data as TopUpOrderRow);
}

export async function fetchMyTopUpOrders(): Promise<TopUpOrderRecord[]> {
  const session = await getCurrentSession();
  if (!session?.user?.id) {
    throw new Error('Sign in is required to view top-up orders.');
  }

  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  const { data, error } = await supabase
    .from('topup_orders')
    .select(
      'id, product_id, carrier, product_type, product_name, recipient_phone, recipient_name, sender_phone, sender_email, sender_phone_verified_at, amount_usd, service_fee_usd, total_usd, refunded_amount_usd, status, payment_status, supplier_status, supplier_reference, created_at, updated_at'
    )
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []).map((row) => mapTopUpOrderRow(row as TopUpOrderRow));
}

export async function fetchMyTopUpOrder(orderId: string): Promise<TopUpOrderRecord | null> {
  const session = await getCurrentSession();
  if (!session?.user?.id) {
    throw new Error('Sign in is required to view top-up orders.');
  }

  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  const { data, error } = await supabase
    .from('topup_orders')
    .select(
      'id, product_id, carrier, product_type, product_name, recipient_phone, recipient_name, sender_phone, sender_email, sender_phone_verified_at, amount_usd, service_fee_usd, total_usd, refunded_amount_usd, status, payment_status, supplier_status, supplier_reference, created_at, updated_at'
    )
    .eq('id', orderId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }

  return data ? mapTopUpOrderRow(data as TopUpOrderRow) : null;
}

function mapTopUpOrderRow(row: TopUpOrderRow): TopUpOrderRecord {
  return {
    id: row.id,
    productId: row.product_id,
    carrier: row.carrier,
    productType: row.product_type,
    productName: row.product_name,
    recipientPhone: row.recipient_phone,
    recipientName: row.recipient_name,
    amountUsd: Number(row.amount_usd),
    serviceFeeUsd: Number(row.service_fee_usd),
    totalUsd: Number(row.total_usd),
    refundedAmountUsd: Number(row.refunded_amount_usd ?? 0),
    status: row.status,
    paymentStatus: row.payment_status,
    supplierStatus: row.supplier_status,
    supplierReference: row.supplier_reference,
    senderPhone: row.sender_phone,
    senderEmail: row.sender_email,
    senderPhoneVerifiedAt: row.sender_phone_verified_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
