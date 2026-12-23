import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '@/lib/supabase';
import { getCurrentSession } from '@/lib/auth';

export type CommercialSaleRequest = {
  account_id: string;
  request_id: string;
  product_id: string;
  recipient_phone: string;
  confirmed_carrier: 'Digicel' | 'Natcom';
  recipient_confirmed: true;
  expected_purchase_cents: number | null;
  expected_selling_cents: number;
};

export type CommercialSaleResult = {
  ok: true;
  transaction_id: string;
  status: 'reserved' | 'processing' | 'unresolved' |
    'completed' | 'failed';
  reconciliation_required: boolean;
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function usdToCents(value: number): number {
  const cents = Math.round(value * 100);

  if (
    !Number.isFinite(value) ||
    !Number.isSafeInteger(cents) ||
    cents <= 0 ||
    Math.abs(value * 100 - cents) > 0.000001
  ) {
    throw new Error('INVALID_SALE_PRICE');
  }

  return cents;
}

export function createSaleRequestId(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error('SECURE_REQUEST_ID_UNAVAILABLE');
  }

  return globalThis.crypto.randomUUID();
}

export function validateSaleRequest(
  value: unknown
): value is CommercialSaleRequest {
  if (!value || typeof value !== 'object') return false;

  const r = value as CommercialSaleRequest;

  return (
    typeof r.account_id === 'string' &&
    UUID.test(r.account_id) &&
    typeof r.request_id === 'string' &&
    UUID.test(r.request_id) &&
    typeof r.product_id === 'string' &&
    UUID.test(r.product_id) &&
    typeof r.recipient_phone === 'string' &&
    /^\+509[0-9]{8}$/.test(r.recipient_phone) &&
    (
      r.confirmed_carrier === 'Digicel' ||
      r.confirmed_carrier === 'Natcom'
    ) &&
    r.recipient_confirmed === true &&
    Number.isSafeInteger(r.expected_selling_cents) &&
    r.expected_selling_cents > 0 &&
    (
      r.expected_purchase_cents === null ||
      (
        typeof r.expected_purchase_cents === 'number' &&
        Number.isSafeInteger(r.expected_purchase_cents) &&
        r.expected_purchase_cents > 0 &&
        r.expected_selling_cents >= r.expected_purchase_cents
      )
    )
  );
}

function storageKey(userId: string, accountId: string) {
  if (!UUID.test(userId) || !UUID.test(accountId)) {
    throw new Error('INVALID_SALE_STORAGE_SCOPE');
  }

  return `boulio:commercial-sale:v1:${userId}:${accountId}`;
}

export async function loadPendingSale(
  userId: string,
  accountId: string
): Promise<CommercialSaleRequest | null> {
  const raw = await AsyncStorage.getItem(
    storageKey(userId, accountId)
  );

  if (raw === null) return null;

  const request: unknown = JSON.parse(raw);

  if (
    !validateSaleRequest(request) ||
    request.account_id !== accountId
  ) {
    throw new Error('INVALID_PENDING_SALE');
  }

  return request;
}

export async function persistPendingSale(
  userId: string,
  request: CommercialSaleRequest
): Promise<void> {
  if (!validateSaleRequest(request)) {
    throw new Error('INVALID_SALE_REQUEST');
  }

  const existing = await loadPendingSale(
    userId,
    request.account_id
  );

  const serialized = JSON.stringify(request);

  if (existing && JSON.stringify(existing) !== serialized) {
    throw new Error('OUTSTANDING_SALE_EXISTS');
  }

  const key = storageKey(userId, request.account_id);

  await AsyncStorage.setItem(key, serialized);

  if (await AsyncStorage.getItem(key) !== serialized) {
    throw new Error('SALE_PERSISTENCE_UNCONFIRMED');
  }
}

async function executeCommercialSaleInternal(
  userId: string,
  request: CommercialSaleRequest
): Promise<CommercialSaleResult> {
  if (!supabase) {
    throw new Error('SUPABASE_UNAVAILABLE');
  }

  if (!validateSaleRequest(request)) {
    throw new Error('INVALID_SALE_REQUEST');
  }

  const session = await getCurrentSession();

  if (!session || session.user.id !== userId) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  // Never resubmit a previously outstanding request.
  const outstanding = await loadPendingSale(
    userId,
    request.account_id
  );

  if (outstanding) {
    throw new Error('OUTSTANDING_SALE_EXISTS');
  }

  await persistPendingSale(userId, request);

  const { data, error } = await supabase.functions.invoke(
    'commercial-execute-sale',
    {
      body: request,
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    }
  );

  if (error) {
    const response = (
      error as { context?: unknown }
    ).context;

    if (
      response instanceof Response &&
      response.status === 503
    ) {
      let disabled = false;

      try {
        const body = await response.clone().json();

        disabled =
          body?.ok === false &&
          body?.code === 'COMMERCIAL_SALES_NOT_ENABLED';
      } catch {
        // Unknown response: preserve the pending request.
      }

      if (disabled) {
        // This attempt started without an outstanding request.
        // The backend explicitly rejected it before execution.
        const existing = await loadPendingSale(
          userId,
          request.account_id
        );

        if (
          !existing ||
          JSON.stringify(existing) !== JSON.stringify(request)
        ) {
          throw new Error('SALE_STORAGE_CONFLICT');
        }

        const key = storageKey(userId, request.account_id);

        await AsyncStorage.removeItem(key);

        if (await AsyncStorage.getItem(key) !== null) {
          throw new Error('SALE_STORAGE_CONFLICT');
        }

        throw new Error('COMMERCIAL_SALES_NOT_ENABLED');
      }
    }

    throw new Error('COMMERCIAL_SALE_UNCONFIRMED');
  }

  if (
    data?.ok !== true ||
    typeof data.transaction_id !== 'string' ||
    !UUID.test(data.transaction_id) ||
    ![
      'reserved',
      'processing',
      'unresolved',
      'completed',
      'failed',
    ].includes(data.status) ||
    typeof data.reconciliation_required !== 'boolean'
  ) {
    throw new Error('INVALID_SALE_RESPONSE');
  }

  const terminal =
    data.status === 'completed' ||
    data.status === 'failed';

  if (data.reconciliation_required !== !terminal) {
    throw new Error('INCONSISTENT_SALE_RESPONSE');
  }

  return data as CommercialSaleResult;
}


const activeSubmissions = new Set<string>();

async function clearTerminalSale(
  userId: string,
  request: CommercialSaleRequest,
  result: CommercialSaleResult
): Promise<void> {
  if (
    result.reconciliation_required ||
    !['completed', 'failed'].includes(result.status)
  ) {
    throw new Error('SALE_NOT_TERMINAL');
  }

  const existing = await loadPendingSale(
    userId,
    request.account_id
  );

  if (
    !existing ||
    JSON.stringify(existing) !== JSON.stringify(request)
  ) {
    throw new Error('SALE_STORAGE_CONFLICT');
  }

  await AsyncStorage.removeItem(
    storageKey(userId, request.account_id)
  );
}

export async function executeCommercialSale(
  userId: string,
  request: CommercialSaleRequest
): Promise<CommercialSaleResult> {
  const key = storageKey(userId, request.account_id);

  if (activeSubmissions.has(key)) {
    throw new Error('SALE_SUBMISSION_IN_PROGRESS');
  }

  activeSubmissions.add(key);

  try {
    const result = await executeCommercialSaleInternal(
      userId,
      request
    );

    if (
      !result.reconciliation_required &&
      ['completed', 'failed'].includes(result.status)
    ) {
      try {
        await clearTerminalSale(userId, request, result);
      } catch {
        // Preserve the authoritative transaction outcome.
        // Outstanding storage must continue to block new sales.
      }
    }

    return result;
  } finally {
    activeSubmissions.delete(key);
  }
}


export type CommercialRecoveredSale = CommercialSaleResult & {
  account_id: string;
  request_id: string;
  product_id: string;
  product_name: string;
  carrier: 'Digicel' | 'Natcom';
  product_type: 'airtime' | 'data';
  recipient_benefits: unknown[];
  purchase_cents: number | null;
  selling_cents: number;
  created_at: string;
};

function validateRecoveredSale(
  value: unknown,
  accountId: string,
  requestId?: string
): CommercialRecoveredSale | null {
  if (value === null) return null;

  if (!value || typeof value !== 'object') {
    throw new Error('INVALID_RECOVERED_SALE');
  }

  const r = value as CommercialRecoveredSale;

  if (
    r.account_id !== accountId ||
    typeof r.transaction_id !== 'string' ||
    !UUID.test(r.transaction_id) ||
    typeof r.request_id !== 'string' ||
    !UUID.test(r.request_id) ||
    (requestId !== undefined && r.request_id !== requestId) ||
    typeof r.product_id !== 'string' ||
    !UUID.test(r.product_id) ||
    typeof r.product_name !== 'string' ||
    !['Digicel', 'Natcom'].includes(r.carrier) ||
    !['airtime', 'data'].includes(r.product_type) ||
    !Array.isArray(r.recipient_benefits) ||
    !Number.isSafeInteger(r.selling_cents) ||
    r.selling_cents <= 0 ||
    (
      r.purchase_cents !== null &&
      (
        typeof r.purchase_cents !== 'number' ||
        !Number.isSafeInteger(r.purchase_cents) ||
        r.purchase_cents <= 0 ||
        r.selling_cents < r.purchase_cents
      )
    ) ||
    !['reserved', 'processing', 'unresolved',
      'completed', 'failed'].includes(r.status) ||
    typeof r.created_at !== 'string' ||
    !Number.isFinite(Date.parse(r.created_at))
  ) {
    throw new Error('INVALID_RECOVERED_SALE');
  }

  const terminal =
    r.status === 'completed' || r.status === 'failed';

  if (r.reconciliation_required !== !terminal) {
    throw new Error('INCONSISTENT_SALE_RESPONSE');
  }

  return { ...r, ok: true };
}

export async function getPendingServerSale(
  accountId: string
): Promise<CommercialRecoveredSale | null> {
  if (!supabase || !UUID.test(accountId)) {
    throw new Error('SALE_RECOVERY_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_pending_sale',
    { p_account_id: accountId }
  );

  if (error) throw new Error('SALE_RECOVERY_UNAVAILABLE');

  const result = validateRecoveredSale(data, accountId);

  if (result && !result.reconciliation_required) {
    throw new Error('INVALID_PENDING_SERVER_SALE');
  }

  return result;
}

export async function getServerSaleStatus(
  accountId: string,
  requestId: string
): Promise<CommercialRecoveredSale | null> {
  if (!supabase || !UUID.test(accountId) || !UUID.test(requestId)) {
    throw new Error('SALE_RECOVERY_UNAVAILABLE');
  }

  const { data, error } = await supabase.rpc(
    'commercial_get_sale_status',
    {
      p_account_id: accountId,
      p_request_id: requestId,
    }
  );

  if (error) throw new Error('SALE_RECOVERY_UNAVAILABLE');

  return validateRecoveredSale(data, accountId, requestId);
}


export type CommercialSaleRestoration = {
  localRequest: CommercialSaleRequest | null;
  recoveredSale: CommercialRecoveredSale | null;
  outstanding: boolean;
};

export async function restoreCommercialSale(
  userId: string,
  accountId: string
): Promise<CommercialSaleRestoration> {
  const session = await getCurrentSession();

  if (!session || session.user.id !== userId) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const localRequest = await loadPendingSale(userId, accountId);

  const localResult = localRequest
    ? await getServerSaleStatus(
        accountId,
        localRequest.request_id
      )
    : null;

  if (localRequest && localResult) {
    if (
      localResult.product_id !== localRequest.product_id ||
      localResult.carrier !== localRequest.confirmed_carrier ||
      (
        localResult.purchase_cents !== null &&
        localRequest.expected_purchase_cents !== null &&
        localResult.purchase_cents !==
          localRequest.expected_purchase_cents
      ) ||
      localResult.selling_cents !==
        localRequest.expected_selling_cents
    ) {
      throw new Error('SALE_RECOVERY_SNAPSHOT_CONFLICT');
    }
  }

  const serverPending = await getPendingServerSale(accountId);

  if (
    localRequest &&
    serverPending &&
    serverPending.request_id !== localRequest.request_id &&
    (!localResult || localResult.reconciliation_required)
  ) {
    throw new Error('SALE_RECOVERY_REQUEST_CONFLICT');
  }

  return {
    localRequest,
    recoveredSale: serverPending ?? localResult,
    outstanding: Boolean(
      (localRequest && !localResult) ||
      serverPending ||
      localResult?.reconciliation_required
    ),
  };
}

export async function acknowledgeRecoveredSale(
  userId: string,
  request: CommercialSaleRequest
): Promise<void> {
  const session = await getCurrentSession();

  if (!session || session.user.id !== userId) {
    throw new Error('AUTHENTICATION_REQUIRED');
  }

  const result = await getServerSaleStatus(
    request.account_id,
    request.request_id
  );

  if (
    !result ||
    result.reconciliation_required ||
    result.product_id !== request.product_id ||
    result.carrier !== request.confirmed_carrier ||
    (
      result.purchase_cents !== null &&
      request.expected_purchase_cents !== null &&
      result.purchase_cents !== request.expected_purchase_cents
    ) ||
    result.selling_cents !== request.expected_selling_cents
  ) {
    throw new Error('SALE_RECOVERY_UNCONFIRMED');
  }

  await clearTerminalSale(userId, request, result);

  if (await loadPendingSale(userId, request.account_id)) {
    throw new Error('SALE_STORAGE_CONFLICT');
  }
}
