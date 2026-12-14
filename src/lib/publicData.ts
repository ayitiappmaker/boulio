import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getDrawsForState } from '@/lib/lotterySessions';
import type {
  LotteryDraw,
  LotteryGame,
  LotteryResult,
  LotteryState,
  TopUpCarrier,
  TopUpProduct,
} from '@/lib/types';

export type LotteryResultsDateFilter = 'Any' | 'Today' | 'Yesterday' | 'Older';

export type LotteryResultsFilters = {
  state?: LotteryState | 'All';
  game?: LotteryGame | 'All';
  draw?: LotteryDraw | 'All';
  date?: LotteryResultsDateFilter;
};

export type LotteryResultTrustStatus = 'sample' | 'stale' | 'source_matched' | 'verified';

export type PublicLotteryResult = LotteryResult & {
  source: string;
  publishedAt: string | null;
  trustStatus: LotteryResultTrustStatus;
  verificationStatus: 'source_matched' | 'formally_verified' | null;
  verifiedAt: string | null;
  correctionVersion: number | null;
};

export type LotteryResultsFeed = {
  results: PublicLotteryResult[];
  status: LotteryResultTrustStatus | 'unavailable';
  source: string | null;
  updatedAt: string | null;
};

export const LOTTERY_DRAW_TIME_ZONE = 'America/New_York';

type LotteryResultRow = {
  id: string;
  state: LotteryState;
  game: LotteryGame;
  draw: LotteryDraw;
  result_date: string;
  numbers: string[];
  source: string;
  created_at?: string;
  verification_status?: 'source_matched' | 'formally_verified' | null;
  verified_at?: string | null;
  correction_version?: number | null;
};

type TopUpProductRow = {
  id: string;
  carrier: TopUpCarrier;
  product_type: TopUpProduct['productType'];
  name: string;
  bundle_label: string | null;
  amount_usd: number | string;
  service_fee_usd: number | string;
  total_usd?: number | string;
  active: boolean;
  external_provider?: string | null;
  external_product_id?: string | null;
  external_product_metadata?: Record<string, unknown> | null;
};

export async function fetchLatestLotteryResults(): Promise<LotteryResult[]> {
  const results = await loadLotteryResults();
  return results;
}

export async function fetchLotteryResults(filters: LotteryResultsFilters = {}): Promise<LotteryResult[]> {
  const results = await loadLotteryResults();
  return applyLotteryFilters(results, filters);
}

export async function fetchLotteryResultsFeed(
  filters: LotteryResultsFilters = {}
): Promise<LotteryResultsFeed> {
  const results = applyLotteryFilters(await loadLotteryResults(), filters) as PublicLotteryResult[];
  const statuses = new Set(results.map((result) => result.trustStatus));
  const status: LotteryResultsFeed['status'] = !results.length
    ? 'unavailable'
    : statuses.has('sample')
      ? 'sample'
      : statuses.has('stale')
        ? 'stale'
        : statuses.has('source_matched')
          ? 'source_matched'
        : 'verified';

  return {
    results,
    status,
    source: getSharedValue(results.map((result) => result.source)),
    updatedAt: getLatestTimestamp(results.map((result) => result.publishedAt)),
  };
}

export async function fetchActiveTopUpProducts(): Promise<TopUpProduct[]> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }

  const { data, error } = await supabase
    .from('topup_products')
    .select(
      'id, carrier, product_type, name, bundle_label, amount_usd, service_fee_usd, total_usd, active, external_provider, external_product_id, external_product_metadata'
    )
    .eq('active', true)
    .order('carrier', { ascending: true })
    .order('product_type', { ascending: true })
    .order('amount_usd', { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  const rows = (data ?? []) as TopUpProductRow[];
  return rows.map(mapTopUpProductRow);
}

export function applyLotteryFilters(
  results: LotteryResult[],
  filters: LotteryResultsFilters
): LotteryResult[] {
  const today = getDrawDate();
  const yesterday = shiftIsoDate(today, -1);

  return results.filter((result) => {
    const matchesState = !filters.state || filters.state === 'All' || result.state === filters.state;
    const matchesGame = !filters.game || filters.game === 'All' || result.game === filters.game;
    const matchesDraw = !filters.draw || filters.draw === 'All' || result.draw === filters.draw;
    const matchesDate =
      !filters.date ||
      filters.date === 'Any' ||
      (filters.date === 'Today' && result.date === today) ||
      (filters.date === 'Yesterday' && result.date === yesterday) ||
      (filters.date === 'Older' && result.date < yesterday);

    return (
      matchesState &&
      matchesGame &&
      matchesDraw &&
      matchesDate &&
      getDrawsForState(result.state).includes(result.draw)
    );
  });
}

export function getDrawDate(now = new Date(), timeZone = LOTTERY_DRAW_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

async function loadLotteryResults(): Promise<PublicLotteryResult[]> {
  if (!isSupabaseConfigured || !supabase) {
    return [];
  }

  try {
    const { data, error } = await supabase
      .from('lottery_results')
      .select('id, state, game, draw, result_date, numbers, source, created_at, verification_status, verified_at, correction_version')
      .order('result_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) {
      throw error;
    }

    const rows = (data ?? []) as LotteryResultRow[];
    return sortLotteryResults(
      rows
        .map(mapLotteryResultRow)
        .filter((result) => result.source && result.winningNumbers.length > 0 &&
          getDrawsForState(result.state).includes(result.draw))
    );
  } catch (error) {
    reportLoadFailure('lottery results; results unavailable', error);
    return [];
  }
}

function mapLotteryResultRow(row: LotteryResultRow): PublicLotteryResult {
  const source = row.source.trim();
  return {
    id: row.id,
    state: row.state,
    game: row.game,
    draw: row.draw,
    date: row.result_date,
    winningNumbers: row.numbers.map(String),
    source,
    publishedAt: row.created_at ?? null,
    verificationStatus: row.verification_status ?? null,
    verifiedAt: row.verified_at ?? null,
    correctionVersion: row.correction_version ?? null,
    trustStatus: row.verification_status === 'source_matched' ? 'source_matched'
      : getTrustStatus(source, row.result_date, row.created_at),
  };
}

function mapTopUpProductRow(row: TopUpProductRow): TopUpProduct {
  const price = Number(row.amount_usd);
  const serviceFee = Number(row.service_fee_usd);
  const total = Number(row.total_usd ?? price + serviceFee);
  return {
    id: row.id,
    carrier: row.carrier,
    productType: row.product_type,
    active: row.active,
    name: row.name,
    bundleLabel: row.bundle_label,
    amountUsd: price,
    serviceFeeUsd: serviceFee,
    totalUsd: total,
    label: row.bundle_label ?? formatCurrency(price),
    price,
    serviceFee,
    externalProvider: row.external_provider ?? null,
    externalProductId: row.external_product_id ?? null,
    externalProductMetadata: row.external_product_metadata ?? null,
  };
}

function sortLotteryResults<Result extends LotteryResult>(results: Result[]): Result[] {
  return results.sort((left, right) => {
    if (left.date === right.date) {
      return left.id.localeCompare(right.id);
    }

    return left.date < right.date ? 1 : -1;
  });
}

function getTrustStatus(
  source: string,
  resultDate: string,
  publishedAt?: string
): LotteryResultTrustStatus {
  if (/\b(mock|sample|demo|fixture|test)\b/i.test(source)) {
    return 'sample';
  }

  if (publishedAt && resultDate === getDrawDate()) {
    const age = Date.now() - Date.parse(publishedAt);
    if (Number.isFinite(age) && age > 48 * 60 * 60 * 1000) {
      return 'stale';
    }
  }

  return 'verified';
}

function getSharedValue(values: string[]) {
  const unique = [...new Set(values.filter(Boolean))];
  return unique.length === 1 ? unique[0] : null;
}

function getLatestTimestamp(values: (string | null)[]) {
  return values
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null;
}

function shiftIsoDate(date: string, amount: number) {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + amount));
  return shifted.toISOString().slice(0, 10);
}

function formatCurrency(value: number) {
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

function reportLoadFailure(sourceName: string, error: unknown) {
  const message = error instanceof Error ? error.message : 'Unknown error';
  console.warn(`[boulio] Could not load ${sourceName}. ${message}`);
}
