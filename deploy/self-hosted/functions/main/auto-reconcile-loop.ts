import { logInternal } from './logging.ts'
import {
  AUTO_RECONCILE_ACTION,
  AUTO_RECONCILE_STOP_CODE,
  AUTO_RECONCILE_TICK_MS,
  accumulateReconcilePage,
  createReconcileScheduler,
  isAutoReconcileEnabled,
  runReconcileTick,
  type ReconcileAuditRecord,
  type ReconcileCandidate,
} from '../_shared/autoReconcile.ts'

const PAGE_SIZE = 50
const MAX_PAGES = 40

export function startAutoReconcileLoop(): void {
  const scheduler = createReconcileScheduler({
    intervalMs: AUTO_RECONCILE_TICK_MS,
    log: (message) => logInternal('main', 'warning', message),
    runTick: runProductionTick,
  })
  scheduler.start()
}

async function runProductionTick() {
  if (!isAutoReconcileEnabled(Deno.env.get('BOULIO_AUTO_RECONCILE'))) {
    return
  }

  const baseUrl = Deno.env.get('SUPABASE_URL')?.trim().replace(/\/$/, '') ?? ''
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? ''
  const adminSecret = Deno.env.get('FULFILLMENT_ADMIN_SECRET')?.trim() ?? ''
  if (!baseUrl || !serviceRoleKey || !adminSecret) {
    logInternal('main', 'warning', 'BOULIO_AUTO_RECONCILE skipped: fulfillment configuration is incomplete')
    return
  }

  const result = await runReconcileTick({
    enabled: true,
    now: Date.now(),
    load: () => loadCandidates(baseUrl, serviceRoleKey),
    stop: (order, reason) => recordStop(baseUrl, serviceRoleKey, order, reason),
    reconcile: (order) => requestReconcile(baseUrl, serviceRoleKey, adminSecret, order.id),
  })
  if (result.selectedId) {
    logInternal('main', 'info', `BOULIO_AUTO_RECONCILE checked ${result.selectedId}`)
  }
}

async function loadCandidates(baseUrl: string, serviceRoleKey: string) {
  let orders: ReconcileCandidate[] = []
  let audits: ReconcileAuditRecord[] = []
  let stops: Array<{ order: ReconcileCandidate; reason: 'attempt_cap' | 'window_elapsed' }> = []
  let offset = 0

  for (let page = 0; page < MAX_PAGES && orders.length < PAGE_SIZE; page += 1) {
    const listed = await readJson<ReconcileCandidate[]>(
      `${baseUrl}/rest/v1/topup_orders?payment_status=eq.paid&status=eq.processing&supplier_status=eq.pending&supplier_reference=not.is.null&select=id,payment_status,status,supplier_status,supplier_reference,created_at&order=created_at.asc&limit=${PAGE_SIZE}&offset=${offset}`,
      serviceRoleKey,
    )
    const batch = Array.isArray(listed) ? listed : []
    if (batch.length === 0) {
      break
    }
    offset += batch.length
    const ids = batch.map((order) => order.id).filter((id) => id).join(',')
    const logged = ids
      ? await readJson<ReconcileAuditRecord[]>(
          `${baseUrl}/rest/v1/fulfillment_action_logs?action=eq.${AUTO_RECONCILE_ACTION}&target_id=in.(${ids})&select=target_id,supplier_reference,created_at,response_code&order=created_at.asc&limit=1000`,
          serviceRoleKey,
        )
      : []
    const accumulated = accumulateReconcilePage({
      now: Date.now(),
      retained: orders,
      retainedAudits: audits,
      stops,
      batch,
      batchAudits: Array.isArray(logged) ? logged : [],
      limit: PAGE_SIZE,
    })
    orders = accumulated.retained
    audits = accumulated.audits
    stops = accumulated.stops
    if (accumulated.full || batch.length < PAGE_SIZE) {
      break
    }
  }

  return { orders, audits, stops }
}

async function recordStop(
  baseUrl: string,
  serviceRoleKey: string,
  order: ReconcileCandidate,
  reason: 'attempt_cap' | 'window_elapsed',
) {
  const response = await fetch(`${baseUrl}/rest/v1/fulfillment_action_logs`, {
    method: 'POST',
    headers: serviceHeaders(serviceRoleKey),
    body: JSON.stringify({
      admin_user_id: null,
      admin_email: null,
      action: AUTO_RECONCILE_ACTION,
      target_type: 'topup_order',
      target_id: order.id,
      order_status_before: order.status,
      supplier_status_before: order.supplier_status,
      order_status_after: order.status,
      supplier_status_after: order.supplier_status,
      ok: false,
      response_code: AUTO_RECONCILE_STOP_CODE,
      response_message: reason,
      supplier_reference: order.supplier_reference,
      dtone_transaction_id: null,
      safe_response: { code: AUTO_RECONCILE_STOP_CODE },
    }),
  })
  if (!response.ok) {
    logInternal('main', 'warning', 'BOULIO_AUTO_RECONCILE stop_audit_failed')
  }
  await response.arrayBuffer().catch(() => undefined)
}

async function requestReconcile(baseUrl: string, serviceRoleKey: string, adminSecret: string, orderId: string) {
  const response = await fetch(`${baseUrl}/functions/v1/fulfill-topup`, {
    method: 'POST',
    headers: {
      ...serviceHeaders(serviceRoleKey),
      'x-fulfillment-admin-secret': adminSecret,
    },
    body: JSON.stringify({
      target_type: 'topup_order',
      target_id: orderId,
      mode: 'reconcile',
    }),
  })
  const text = await response.text().catch(() => '')
  let code = ''
  try {
    const body = JSON.parse(text) as { code?: unknown }
    code = typeof body.code === 'string' ? body.code : ''
  } catch {
    code = ''
  }
  logInternal('main', 'info', `BOULIO_AUTO_RECONCILE result ${orderId} ${response.status} ${code}`)
}

function serviceHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  }
}

async function readJson<T>(url: string, serviceRoleKey: string): Promise<T | null> {
  const response = await fetch(url, { headers: serviceHeaders(serviceRoleKey) })
  if (!response.ok) {
    await response.arrayBuffer().catch(() => undefined)
    return null
  }
  return (await response.json().catch(() => null)) as T | null
}
