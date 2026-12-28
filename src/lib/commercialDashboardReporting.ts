import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';

export type CommercialDashboardReport = {
  account_id: string;
  revenue_cents: number;
  purchase_cents: number;
  gross_profit_cents: number;
  completed_sales: number;
  profit_margin_percent: number | null;
  total_transactions: number;
  completed_transactions: number;
  failed_transactions: number;
  pending_transactions: number;
  delivery_success_percent: number | null;
  sales_series: {
    bucket_start: string;
    revenue_cents: number;
    gross_profit_cents: number;
  }[];
  recent_transactions: {
    transaction_id: string;
    created_at: string;
    product_name: string;
    selling_cents: number;
    gross_profit_cents: number | null;
    status: 'reserved' | 'processing' | 'completed' | 'failed' | 'unresolved';
  }[];
};

export async function getCommercialDashboardReport(
  accountId: string,
  startDate: string,
  endDate: string,
  role: 'owner' | 'agent' = 'owner',
): Promise<CommercialDashboardReport> {
  if (!supabase || !await getCurrentSession()) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  end.setDate(end.getDate() + 1);

  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    start >= end
  ) {
    throw new Error('INVALID_REPORTING_PERIOD');
  }

  const { data, error } = await supabase.rpc(
    role === 'agent'
      ? 'commercial_agent_dashboard_reporting'
      : 'commercial_dashboard_reporting',
    {
      p_account_id: accountId,
      p_start_at: start.toISOString(),
      p_end_at: end.toISOString(),
      p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  );

  if (error || !data || data.account_id !== accountId) {
    throw new Error('DASHBOARD_REPORTING_UNAVAILABLE');
  }

  const fields = [
    'revenue_cents',
    'purchase_cents',
    'gross_profit_cents',
    'completed_sales',
    'total_transactions',
    'completed_transactions',
    'failed_transactions',
    'pending_transactions',
  ] as const;

  for (const field of fields) {
    if (
      !Number.isSafeInteger(data[field]) ||
      data[field] < 0
    ) {
      throw new Error('INVALID_DASHBOARD_REPORT');
    }
  }

  for (const field of [
    'profit_margin_percent',
    'delivery_success_percent',
  ] as const) {
    const value = data[field];

    if (
      value !== null &&
      (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 100
      )
    ) {
      throw new Error('INVALID_DASHBOARD_REPORT');
    }
  }

  const validCents = (value: unknown) =>
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0;

  const validTimestamp = (value: unknown) =>
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value));

  if (
    !Array.isArray(data.sales_series) ||
    data.sales_series.length > 367 ||
    data.sales_series.some((row: any) =>
      !row ||
      !validTimestamp(row.bucket_start) ||
      !validCents(row.revenue_cents) ||
      !validCents(row.gross_profit_cents) ||
      row.gross_profit_cents > row.revenue_cents
    )
  ) {
    throw new Error('INVALID_REPORTING_SERIES');
  }

  if (
    !Array.isArray(data.recent_transactions) ||
    data.recent_transactions.length > 5 ||
    data.recent_transactions.some((row: any) =>
      !row ||
      typeof row.transaction_id !== 'string' ||
      !validTimestamp(row.created_at) ||
      typeof row.product_name !== 'string' ||
      !validCents(row.selling_cents) ||
      ![
        'reserved', 'processing', 'completed',
        'failed', 'unresolved'
      ].includes(row.status) ||
      (
        row.status === 'completed'
          ? !validCents(row.gross_profit_cents) ||
            row.gross_profit_cents > row.selling_cents
          : row.gross_profit_cents !== null
      )
    )
  ) {
    throw new Error('INVALID_RECENT_TRANSACTIONS');
  }

  return data as CommercialDashboardReport;
}
