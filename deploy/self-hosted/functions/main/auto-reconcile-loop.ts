import { logInternal } from './logging.ts'
import { isAutomationAuthorized } from '../_shared/automationAuthorization.ts'
import {
  AUTO_RECONCILE_ACTION,
  AUTO_RECONCILE_STOP_CODE,
  AUTO_RECONCILE_TICK_MS,
  buildDueBetaReconcileOrderQuery,
  createReconcileScheduler,
  isAutoReconcileEnabled,
  runReconcileTick,
  scanReconcileOrders,
  type ReconcileAuditRecord,
  type ReconcileCandidate,
  type ReconcileScanCursor,
} from '../_shared/autoReconcile.ts'

const PAGE_SIZE = 50
const MAX_PAGES = 40
const SCAN_LIMIT = PAGE_SIZE * MAX_PAGES
let scanCursor: ReconcileScanCursor = null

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
  const betaAllowlist = Deno.env.get('BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS') ?? ''
  const mode = Deno.env.get('BOULIO_AUTO_RECONCILE_MODE')
  const cutoff = Deno.env.get('BOULIO_AUTOMATION_GENERAL_CUTOFF')
  if (!baseUrl || !serviceRoleKey || !adminSecret) {
    logInternal('main', 'warning', 'BOULIO_AUTO_RECONCILE skipped: fulfillment configuration is incomplete')
    return
  }

  const now = Date.now()
  // Empty allowlist means supervised beta authorizes no orders, even when enabled.
  const probe = buildDueBetaReconcileOrderQuery({ betaAllowlist, mode, cutoff, limit: 1, now })
  if (!probe.ok) {
    return
  }

  const result = await runReconcileTick({
    enabled: true,
    now,
    load: () => loadCandidates(baseUrl, serviceRoleKey, betaAllowlist, mode, cutoff, now),
    stop: (order, reason) => recordStop(baseUrl, serviceRoleKey, order, reason),
    reconcile: (order) => requestReconcile(baseUrl, serviceRoleKey, adminSecret, order.id),
  })
  if (result.selectedId) {
    logInternal('main', 'info', `BOULIO_AUTO_RECONCILE checked ${result.selectedId}`)
  }
}

async function loadCandidates(
  baseUrl: string,
  serviceRoleKey: string,
  betaAllowlist: string,
  mode: string | null,
  cutoff: string | null,
  now: number,
) {
  const scanned = await scanReconcileOrders({
    now,
    cursor: scanCursor,
    scanLimit: SCAN_LIMIT,
    pageSize: PAGE_SIZE,
    dueLimit: PAGE_SIZE,
    fetchPage: (after, limit) => fetchOrderPage(baseUrl, serviceRoleKey, betaAllowlist, mode, cutoff, after, limit, now),
    fetchAudits: (orders) => fetchOrderAudits(baseUrl, serviceRoleKey, orders),
  })
  scanCursor = scanned.cursor
  return { orders: scanned.orders, audits: scanned.audits, stops: scanned.stops }
}

async function fetchOrderPage(
  baseUrl: string,
  serviceRoleKey: string,
  betaAllowlist: string,
  mode: string | null,
  cutoff: string | null,
  after: ReconcileScanCursor,
  limit: number,
  now: number,
) {
  const query = buildDueBetaReconcileOrderQuery({ betaAllowlist, mode, cutoff, after, limit, now })
  if (!query.ok) {
    return []
  }
  const listed = await readJson<ReconcileCandidate[]>(`${baseUrl}${query.path}`, serviceRoleKey)
  return Array.isArray(listed) ? listed.filter((order) => isAutomationAuthorized({ mode, orderId: order.id, allowlist: betaAllowlist, cutoff, order })) : []
}

async function fetchOrderAudits(baseUrl: string, serviceRoleKey: string, orders: ReconcileCandidate[]) {
  const ids = orders.map((order) => order.id).filter((id) => id).join(',')
  if (!ids) {
    return []
  }
  const logged = await readJson<ReconcileAuditRecord[]>(
    `${baseUrl}/rest/v1/fulfillment_action_logs?action=eq.${AUTO_RECONCILE_ACTION}&target_id=in.(${ids})&select=target_id,supplier_reference,created_at,response_code&order=created_at.asc&limit=1000`,
    serviceRoleKey,
  )
  return Array.isArray(logged) ? logged : []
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
