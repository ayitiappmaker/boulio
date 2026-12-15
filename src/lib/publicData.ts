import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getDrawsForState } from '@/lib/lotterySessions';
import { readExpoPublicEnv } from '@/lib/expoPublicEnv';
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
  unavailableReason?: 'source';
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
  filters: LotteryResultsFilters = {},
  drawDate = getDrawDate(),
): Promise<LotteryResultsFeed> {
  let results: PublicLotteryResult[];
  try {
    const direct = await loadDirectLotteryResults(drawDate);
    const existing = direct && (!direct.states.includes('Florida') || !direct.states.includes('New York'))
      ? (await loadLotteryResults()).filter((result) =>
          (result.state === 'Florida' || result.state === 'New York') && !direct.states.includes(result.state))
      : [];
    results = applyLotteryFilters(direct ? [...direct.results, ...existing] : await loadLotteryResults(), filters) as PublicLotteryResult[];
  } catch {
    return { results: [], status: 'unavailable', source: null, updatedAt: null, unavailableReason: 'source' };
  }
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

async function loadDirectLotteryResults(drawDate: string): Promise<{ states: LotteryState[]; results: PublicLotteryResult[] } | null> {
  const base = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_URL').replace(/\/$/, '');
  const anonKey = readExpoPublicEnv('EXPO_PUBLIC_SUPABASE_ANON_KEY');
  if (!base || !anonKey || !/^\d{4}-\d{2}-\d{2}$/.test(drawDate)) {
    throw new Error('invalid results configuration');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 26_000);
  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(`${base}/functions/v1/kontak-lottery-results?date=${drawDate}`, {
      method: 'GET', headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
      signal: controller.signal,
    });
    if (response.status === 404) return null; // Existing deployment has no function yet.
    if (!response.ok) throw new Error('result feed unavailable');
    payload = await response.json();
  } finally { clearTimeout(timer); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid result feed');
  const envelope = payload as { mode?: unknown; date?: unknown; states?: unknown; results?: unknown };
  if (envelope.mode === 'disabled') return null;
  if (envelope.mode !== 'kontak' || envelope.date !== drawDate || !Array.isArray(envelope.states) ||
      envelope.states.length === 0 || envelope.states.length > 6 ||
      envelope.states.some((state) => !['Florida', 'New York', 'Georgia', 'New Jersey', 'Tennessee', 'Texas'].includes(state)) ||
      new Set(envelope.states).size !== envelope.states.length ||
      !Array.isArray(envelope.results) || envelope.results.length > 500) {
    throw new Error('invalid result feed');
  }
  const states = envelope.states as LotteryState[];
  const seen = new Set<string>();
  const results = envelope.results.map((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid result');
    const result = value as PublicLotteryResult;
    if (!states.includes(result.state) ||
        !getDrawsForState(result.state).includes(result.draw) || result.date !== drawDate ||
        !['Pick 3', 'Pick 4'].includes(result.game) ||
        !Array.isArray(result.winningNumbers) ||
        result.winningNumbers.length !== (result.game === 'Pick 3' ? 3 : 4) ||
        result.winningNumbers.some((digit) => typeof digit !== 'string' || !/^[0-9]$/.test(digit)) ||
        !['source_matched', 'formally_verified'].includes(result.verificationStatus ?? '') ||
        result.trustStatus !== (result.verificationStatus === 'formally_verified' ? 'verified' : 'source_matched') ||
        typeof result.source !== 'string' || !result.source.startsWith('https://') ||
        result.correctionVersion !== null ||
        (result.verificationStatus === 'source_matched' && result.verifiedAt !== null) ||
        (result.verificationStatus === 'formally_verified' && typeof result.verifiedAt !== 'string')) {
      throw new Error('invalid result');
    }
    const identity = `${result.state}:${result.game}:${result.draw}:${result.date}`;
    if (seen.has(identity)) throw new Error('duplicate result');
    seen.add(identity);
    return result;
  });
  return { states, results };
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
      .select('id, state, game, draw, result_date, numbers, source, created_at')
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
    verificationStatus: null,
    verifiedAt: null,
    correctionVersion: null,
    trustStatus: getTrustStatus(source, row.result_date, row.created_at),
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
