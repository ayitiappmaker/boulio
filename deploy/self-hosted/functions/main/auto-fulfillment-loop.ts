import { logInternal } from './logging.ts'
import { isAutomationAuthorized } from '../_shared/automationAuthorization.ts'
import {
  AUTO_FULFILLMENT_STALE_SECONDS,
  AUTO_FULFILLMENT_TICK_MS,
  buildDueBetaIntentQuery,
  classifyAutomaticIntentCompletion,
  evaluateInterruptedAutomaticIntent,
  interpretIntentCompletionResult,
  isAutoFulfillmentEnabled,
  isDueFulfillmentIntent,
  type AutomaticOrderSnapshot,
} from '../_shared/autoFulfillment.ts'

type IntentRow = {
  order_id: string
  status: string
  attempts: number
  created_at: string
  claimed_at: string | null
}

type ClaimedIntent = {
  order_id: string
  status: string
  attempts: number
  created_at: string
}

type OrderRow = AutomaticOrderSnapshot & {
  id: string
}

export function startAutoFulfillmentLoop(): void {
  const tick = () => {
    void runProductionTick().catch((error) => {
      logInternal('main', 'warning', 'BOULIO_AUTO_FULFILLMENT tick_failed', error)
    })
  }
  tick()
  setInterval(tick, AUTO_FULFILLMENT_TICK_MS)
}

async function runProductionTick() {
  if (!isAutoFulfillmentEnabled(Deno.env.get('BOULIO_AUTO_FULFILLMENT'))) {
    return
  }

  const baseUrl = Deno.env.get('SUPABASE_URL')?.trim().replace(/\/$/, '') ?? ''
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? ''
  const adminSecret = Deno.env.get('FULFILLMENT_ADMIN_SECRET')?.trim() ?? ''
  const betaAllowlist = Deno.env.get('BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS') ?? ''
  const mode = Deno.env.get('BOULIO_AUTO_FULFILLMENT_MODE')
  const cutoff = Deno.env.get('BOULIO_AUTOMATION_GENERAL_CUTOFF')
  if (!baseUrl || !serviceRoleKey || !adminSecret) {
    logInternal('main', 'warning', 'BOULIO_AUTO_FULFILLMENT skipped: fulfillment configuration is incomplete')
    return
  }

  const selected = await selectDueBetaIntent(baseUrl, serviceRoleKey, betaAllowlist, mode, cutoff)
  if (!selected) {
    return
  }

  const claimed = await claimIntentForOrder(baseUrl, serviceRoleKey, selected.order_id)
  if (!claimed) {
    return
  }
  const claimAttempts = Number(claimed.attempts)
  if (!Number.isFinite(claimAttempts) || claimAttempts < 1) {
    logInternal('main', 'warning', `BOULIO_AUTO_FULFILLMENT invalid_claim_token ${claimed.order_id}`)
    return
  }

  const order = await fetchOrder(baseUrl, serviceRoleKey, claimed.order_id)
  if (!order) {
    await completeIntent(
      baseUrl,
      serviceRoleKey,
      claimed.order_id,
      claimAttempts,
      'pending',
      'ORDER_UNAVAILABLE',
      'Order could not be loaded for automatic fulfillment.',
    )
    return
  }

  if (!isAutomationAuthorized({ mode, orderId: claimed.order_id, allowlist: betaAllowlist, cutoff, order })) {
    await completeIntent(baseUrl, serviceRoleKey, claimed.order_id, claimAttempts, 'cancelled', 'NOT_AUTHORIZED', 'Order is outside the automatic fulfillment activation window.')
    return
  }

  const interrupted = evaluateInterruptedAutomaticIntent(order)
  if (interrupted.action === 'mark') {
    await completeIntent(
      baseUrl,
      serviceRoleKey,
      claimed.order_id,
      claimAttempts,
      interrupted.status,
      interrupted.code,
      interrupted.message,
    )
    logInternal(
      'main',
      'info',
      `BOULIO_AUTO_FULFILLMENT ${interrupted.status} ${claimed.order_id} ${interrupted.code}`,
    )
    return
  }

  const result = await requestAutomaticFulfillment(baseUrl, serviceRoleKey, adminSecret, claimed.order_id)
  const completion = classifyAutomaticIntentCompletion(result)
  if (completion.retryable) {
    await completeIntent(
      baseUrl,
      serviceRoleKey,
      claimed.order_id,
      claimAttempts,
      'pending',
      result.code,
      result.message,
    )
    logInternal('main', 'warning', `BOULIO_AUTO_FULFILLMENT retryable ${claimed.order_id} ${result.code}`)
    return
  }

  await completeIntent(
    baseUrl,
    serviceRoleKey,
    claimed.order_id,
    claimAttempts,
    completion.status,
    result.code,
    result.message,
  )
  logInternal('main', 'info', `BOULIO_AUTO_FULFILLMENT ${completion.status} ${claimed.order_id} ${result.code}`)
}

async function selectDueBetaIntent(
  baseUrl: string,
  serviceRoleKey: string,
  betaAllowlist: string,
  mode: string | null,
  cutoff: string | null,
): Promise<IntentRow | null> {
  const query = buildDueBetaIntentQuery({ betaAllowlist, mode, cutoff, limit: 50 })
  if (!query.ok) {
    return null
  }

  const listed = await readJson<IntentRow[]>(`${baseUrl}${query.path}`, serviceRoleKey)
  if (!Array.isArray(listed) || listed.length === 0) {
    return null
  }

  const now = Date.now()
  return listed.find((intent) => isDueFulfillmentIntent(intent, now)) ?? null
}

async function claimIntentForOrder(
  baseUrl: string,
  serviceRoleKey: string,
  orderId: string,
): Promise<ClaimedIntent | null> {
  const response = await fetch(`${baseUrl}/rest/v1/rpc/claim_topup_fulfillment_intent_for_order`, {
    method: 'POST',
    headers: serviceHeaders(serviceRoleKey),
    body: JSON.stringify({
      p_order_id: orderId,
      p_stale_after_seconds: AUTO_FULFILLMENT_STALE_SECONDS,
    }),
  })
  if (!response.ok) {
    await response.arrayBuffer().catch(() => undefined)
    logInternal('main', 'warning', 'BOULIO_AUTO_FULFILLMENT claim_failed')
    return null
  }
  const rows = (await response.json().catch(() => null)) as ClaimedIntent[] | ClaimedIntent | null
  if (Array.isArray(rows)) {
    return rows[0] ?? null
  }
  if (rows && typeof rows === 'object' && typeof rows.order_id === 'string') {
    return rows
  }
  return null
}

async function fetchOrder(baseUrl: string, serviceRoleKey: string, orderId: string): Promise<OrderRow | null> {
  const listed = await readJson<OrderRow[]>(
    `${baseUrl}/rest/v1/topup_orders?id=eq.${encodeURIComponent(orderId)}&select=id,created_at,paid_at,payment_status,status,supplier_status,supplier_reference,recipient_phone,refunded_amount_usd&limit=1`,
    serviceRoleKey,
  )
  return Array.isArray(listed) ? listed[0] ?? null : null
}

async function completeIntent(
  baseUrl: string,
  serviceRoleKey: string,
  orderId: string,
  claimAttempts: number,
  status: string,
  responseCode: string | null,
  lastError: string | null,
) {
  const response = await fetch(`${baseUrl}/rest/v1/rpc/complete_topup_fulfillment_intent`, {
    method: 'POST',
    headers: serviceHeaders(serviceRoleKey),
    body: JSON.stringify({
      p_order_id: orderId,
      p_claim_attempts: claimAttempts,
      p_status: status,
      p_response_code: responseCode,
      p_last_error: lastError,
    }),
  })
  if (!response.ok) {
    logInternal('main', 'warning', `BOULIO_AUTO_FULFILLMENT complete_failed ${orderId}`)
    await response.arrayBuffer().catch(() => undefined)
    return
  }
  const payload = await response.json().catch(() => null)
  const interpreted = interpretIntentCompletionResult(payload)
  if (!interpreted.accepted) {
    logInternal(
      'main',
      'warning',
      `BOULIO_AUTO_FULFILLMENT complete_rejected ${orderId} ${interpreted.result}`,
    )
  }
}

async function requestAutomaticFulfillment(
  baseUrl: string,
  serviceRoleKey: string,
  adminSecret: string,
  orderId: string,
) {
  try {
    const response = await fetch(`${baseUrl}/functions/v1/fulfill-topup`, {
      method: 'POST',
      headers: {
        ...serviceHeaders(serviceRoleKey),
        'x-fulfillment-admin-secret': adminSecret,
      },
      body: JSON.stringify({
        target_type: 'topup_order',
        target_id: orderId,
        mode: 'automatic',
      }),
    })
    const text = await response.text().catch(() => '')
    let code = ''
    let message = ''
    let ok: boolean | undefined
    try {
      const body = JSON.parse(text) as { code?: unknown; message?: unknown; ok?: unknown }
      code = typeof body.code === 'string' ? body.code : ''
      message = typeof body.message === 'string' ? body.message : ''
      ok = typeof body.ok === 'boolean' ? body.ok : undefined
    } catch {
      code = ''
      message = 'invalid_response'
    }
    return { httpStatus: response.status, code, message, ok }
  } catch {
    return { httpStatus: 0, code: 'REQUEST_FAILED', message: 'fulfill-topup request failed', ok: false }
  }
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
