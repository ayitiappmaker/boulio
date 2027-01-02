import * as jose from 'jsr:@panva/jose@6.3.0'
import { emitLog, logInternal } from './logging.ts'
import { startAutoFulfillmentLoop } from './auto-fulfillment-loop.ts'
import { startAutoReconcileLoop } from './auto-reconcile-loop.ts'
import { startMemoryPressureLoop } from './memory-pressure.ts'

// Vendored from Supabase self-hosted/v0.8.6 at
// d65dacdb74d173f73839c98c09d74ddcc88a6502. Boulio narrows the environment
// inherited by each user worker so unrelated integration secrets are not
// exposed across functions.

logInternal('main', 'info', 'main function started')
startMemoryPressureLoop()
startAutoFulfillmentLoop()
startAutoReconcileLoop()

addEventListener('unhandledrejection', (ev) => {
  // Without preventDefault(), a floating rejection destroys the main worker and the process exits.
  // Sync throws inside timer callbacks are still fatal; wrap them in try/catch.
  ev.preventDefault()
  logInternal('main', 'error', 'unhandled promise rejection in main worker', ev.reason)
})

const MAX_WORKER_RETRIES = 3

const COMMON_FUNCTION_ENV = [
  'SUPABASE_URL',
  'SUPABASE_PUBLIC_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
] as const

const FUNCTION_ENV_ALLOWLIST: Record<string, readonly string[]> = {
  'kontak-lottery-results': [
    'BOULIO_KONTAK_RESULTS_ENABLED',
    'BOULIO_KONTAK_AUTHORIZED_STATES',
    'KONTAK_RESULTS_BASE_URL',
    'BOULIO_RESULTS_API_KEY',
  ],
  'create-payment': [
    ...COMMON_FUNCTION_ENV,
    'STRIPE_SECRET_KEY',
    'STRIPE_EXPECTED_LIVEMODE',
    'CHECKOUT_SUCCESS_URL',
    'CHECKOUT_CANCEL_URL',
  ],
  'stripe-webhook': [
    ...COMMON_FUNCTION_ENV,
    // Read-only Stripe refund lookups for incomplete charge.refunded evidence.
    'STRIPE_SECRET_KEY',
    'STRIPE_WEBHOOK_SECRET',
    'STRIPE_EXPECTED_LIVEMODE',
  ],
  'commercial-registration': [
    ...COMMON_FUNCTION_ENV,
  ],
  'commercial-agent-invitation': [
    ...COMMON_FUNCTION_ENV,
    'COMMERCIAL_INVITE_SMTP_HOST',
    'COMMERCIAL_INVITE_SMTP_PORT',
    'COMMERCIAL_INVITE_SMTP_USER',
    'COMMERCIAL_INVITE_SMTP_PASSWORD',
    'COMMERCIAL_INVITE_SMTP_SENDER',
    'COMMERCIAL_INVITE_SMTP_MODE',
    'COMMERCIAL_INVITE_WEB_ORIGIN',
  ],
  'commercial-execute-sale': [
    ...COMMON_FUNCTION_ENV,
    'COMMERCIAL_SANDBOX_SALES_ENABLED',
    'DTONE_API_BASE_URL',
    'DTONE_API_USERNAME',
    'DTONE_API_PASSWORD',
    'DTONE_TRANSACTIONS_PATH',
    'DTONE_TRANSACTION_LOOKUP_PATH',
  ],
  'commercial-ranged-sale': [
    ...COMMON_FUNCTION_ENV,
    'COMMERCIAL_SANDBOX_SALES_ENABLED',
    'DTONE_API_BASE_URL',
    'DTONE_API_USERNAME',
    'DTONE_API_PASSWORD',
    'DTONE_TRANSACTIONS_PATH',
    'DTONE_TRANSACTION_LOOKUP_PATH',
  ],
  'commercial-reconcile-sale': [
    ...COMMON_FUNCTION_ENV,
    'COMMERCIAL_SANDBOX_RECOVERY_ENABLED',
    'FULFILLMENT_ADMIN_SECRET',
    'DTONE_API_BASE_URL',
    'DTONE_API_USERNAME',
    'DTONE_API_PASSWORD',
    'DTONE_TRANSACTIONS_PATH',
    'DTONE_TRANSACTION_LOOKUP_PATH',
  ],
  'fulfill-topup': [
    ...COMMON_FUNCTION_ENV,
    'FULFILLMENT_ADMIN_SECRET',
    'DTONE_API_BASE_URL',
    'DTONE_API_USERNAME',
    'DTONE_API_PASSWORD',
    'DTONE_TRANSACTIONS_PATH',
    'DTONE_TRANSACTION_LOOKUP_PATH',
    'BOULIO_AUTO_FULFILLMENT',
    'BOULIO_AUTO_FULFILLMENT_BETA_ORDER_IDS',
    'BOULIO_AUTO_FULFILLMENT_MODE',
    'BOULIO_AUTOMATION_GENERAL_CUTOFF',
    'BOULIO_AUTO_RECONCILE',
    'BOULIO_AUTO_RECONCILE_BETA_ORDER_IDS',
    'BOULIO_AUTO_RECONCILE_MODE',
  ],
  'admin-community-action': [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'FULFILLMENT_ADMIN_EMAILS',
    'FULFILLMENT_ADMIN_USER_IDS',
    'COMMUNITY_PUBLIC_IMAGE_BASE_URL',
    'COMMUNITY_SANDBOX_HTTP_ENABLED',
  ],
  'community-profile-image': [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ],
  'community-gallery-image': [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ],
  'admin-fulfillment-action': [
    ...COMMON_FUNCTION_ENV,
    // Commercial administrator reprocessing.
    'COMMERCIAL_SANDBOX_SALES_ENABLED',
    'DTONE_API_BASE_URL',
    'DTONE_API_USERNAME',
    'DTONE_API_PASSWORD',
    'DTONE_TRANSACTIONS_PATH',
    'DTONE_TRANSACTION_LOOKUP_PATH',
    // Administrator Stripe refund operations.
    'STRIPE_EXPECTED_LIVEMODE',
    'BOULIO_ADMIN_REFUND_EXECUTION_ENABLED',
    'BOULIO_ADMIN_COMMERCIAL_REFUND_EXECUTION_ENABLED',
    'STRIPE_SECRET_KEY',
    'FULFILLMENT_ADMIN_SECRET',
    'FULFILLMENT_ADMIN_EMAILS',
    'FULFILLMENT_ADMIN_USER_IDS',
    'BOULIO_AUTO_FULFILLMENT',
  ],
}

const JWT_SECRET = Deno.env.get('JWT_SECRET')
const SUPABASE_JWKS = parseJwks(Deno.env.get('SUPABASE_JWKS'))
const LOCAL_JWKS = SUPABASE_JWKS ? jose.createLocalJWKSet(SUPABASE_JWKS) : null
const VERIFY_JWT = Deno.env.get('VERIFY_JWT') === 'true'

type AuthFailure = {
  code: RequestErrors
  message?: string
}

type FunctionFailure = {
  code: RequestErrors
  message: string
  status: number
}

export enum RequestErrors {
  InvalidLegacyJWT = 'UNAUTHORIZED_LEGACY_JWT',
  InvalidAsymmetricJWT = 'UNAUTHORIZED_ASYMMETRIC_JWT',
  InvalidTokenFormat = 'UNAUTHORIZED_INVALID_JWT_FORMAT',
  UnsupportedTokenAlgorithm = 'UNAUTHORIZED_UNSUPPORTED_TOKEN_ALGORITHM',
  MissingAuthHeader = 'UNAUTHORIZED_NO_AUTH_HEADER',
  NotFound = 'NOT_FOUND',
  BootError = 'BOOT_ERROR',
  EdgeFunctionError = 'EDGE_FUNCTION_ERROR',
  IdleTimeout = 'IDLE_TIMEOUT',
  WorkerResourceLimit = 'WORKER_RESOURCE_LIMIT',
  WorkerError = 'WORKER_ERROR',
  InvalidResponseStatusCode = 'INVALID_RESPONSE_STATUS_CODE',
}

// Errors from this router stay readable from browsers, as on the platform.
// Function responses keep the function's own CORS headers.
const ERROR_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey',
  'Access-Control-Expose-Headers': 'sb-error-code',
}

function getFunctionErrorResponse({ code, message, status }: FunctionFailure): Response {
  return Response.json(
    { code, message },
    {
      status,
      headers: {
        ...ERROR_CORS_HEADERS,
        'sb-error-code': code,
      },
    }
  )
}

function onError(e: unknown): Response {
  const ref = crypto.randomUUID()
  logInternal('main', 'error', `unhandled error in request handler (ref: ${ref})`, e)
  return getFunctionErrorResponse({
    code: RequestErrors.BootError,
    message: `Internal Server Error (ref: ${ref})`,
    status: 503,
  })
}

function handleWorkerResponse(response: Response): Response {
  if (response.status < 500) return response

  const headers = new Headers(response.headers)
  headers.set('sb-error-code', RequestErrors.EdgeFunctionError)

  const exposedHeaders = (headers.get('Access-Control-Expose-Headers') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  if (!exposedHeaders.some((name) => name.toLowerCase() === 'sb-error-code')) {
    exposedHeaders.push('sb-error-code')
  }
  headers.set('Access-Control-Expose-Headers', exposedHeaders.join(', '))

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function resolveRuntimeError(e: unknown): FunctionFailure {
  // These error classes are supplied by Edge Runtime, rather than stock Deno.
  if (e instanceof Deno.errors.InvalidWorkerCreation) {
    return {
      code: RequestErrors.BootError,
      message: 'Function failed to start (please check logs)',
      status: 503,
    }
  }
  if (e instanceof Deno.errors.WorkerRequestCancelled) {
    return {
      code: RequestErrors.WorkerResourceLimit,
      message: 'Function failed due to not having enough compute resources (please check logs)',
      status: 546,
    }
  }
  if (e instanceof Deno.errors.WorkerRequestIdleTimeout) {
    return {
      code: RequestErrors.IdleTimeout,
      message: 'Request idle timeout limit (150s) reached',
      status: 504,
    }
  }
  // No dedicated runtime error class exists for invalid response statuses.
  // The Response constructor throws directly here or inside the user worker.
  if (
    (e instanceof RangeError || e instanceof Deno.errors.InvalidWorkerResponse) &&
    e.message.includes('is not equal to 101 and outside the range [200, 599]')
  ) {
    return {
      code: RequestErrors.InvalidResponseStatusCode,
      message: 'Function returned an invalid HTTP status code (please check logs)',
      status: 500,
    }
  }
  if (
    e instanceof Deno.errors.WorkerAlreadyRetired ||
    e instanceof Deno.errors.InvalidWorkerResponse
  ) {
    return {
      code: RequestErrors.WorkerError,
      message: 'Function exited due to an error (please check logs)',
      status: 500,
    }
  }
  return { code: RequestErrors.EdgeFunctionError, message: 'Internal Server Error', status: 500 }
}

// NOTE:(kallebysantos) We don't check for valid keys but just the bare array parsing,
// let this for 'jose' lib verification
export function parseJwks(raw: string | undefined): jose.JSONWebKeySet | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.keys && Array.isArray(parsed.keys)) {
      return parsed as jose.JSONWebKeySet
    }
    return null
  } catch {
    return null
  }
}

/**
 * Extract JWT token from 'Authorization' header or fallback to 'sb-api-key' compatibility
 *
 * Parses the Authorization header to extract the Bearer token.
 * Expects format: "Bearer <token>"
 *
 * @param req - The HTTP request object
 * @returns The JWT token string or an authentication failure
 */
function extractBearerToken(authHeader: string | null): string | null {
  const tokenParts = (authHeader ?? '').trim().split(/\s+/)
  const [bearer, token] = tokenParts
  if (bearer.toLowerCase() !== 'bearer' || tokenParts.length !== 2 || !token) {
    return null
  }
  return token
}

function getAuthToken(req: Request): string | AuthFailure {
  const authHeader = req.headers.get('authorization')
  const sbApiKeyCompatibilityToken = req.headers.get('sb-api-key')

  if (!authHeader && !sbApiKeyCompatibilityToken) {
    return {
      code: RequestErrors.MissingAuthHeader,
      message: 'Missing authorization header',
    }
  }

  // NOTE:(kallebysantos) Compatibility mode is triggered when all conditions match:
  // - API proxy mints a temp token
  // - Original bearer is not present or is ApiKey
  const bearerToken = extractBearerToken(authHeader)
  const token = !bearerToken || bearerToken.startsWith('sb_')
    ? sbApiKeyCompatibilityToken
    : bearerToken

  if (!token) {
    return {
      code: RequestErrors.InvalidTokenFormat,
      message: 'Invalid JWT format',
    }
  }

  return token
}

function getAuthErrorResponse({ code, message = 'Invalid JWT' }: AuthFailure) {
  return Response.json(
    {
      code,
      message,
      // DEPRECATED: Retained for backward compatibility.
      msg: message,
    },
    {
      status: 401,
      headers: {
        ...ERROR_CORS_HEADERS,
        'sb-error-code': code,
      },
    }
  )
}

async function isValidLegacyJWT(jwt: string): Promise<AuthFailure | null> {
  if (!JWT_SECRET) {
    logInternal('main', 'error', 'JWT_SECRET not available for HS256 token verification')
    return { code: RequestErrors.InvalidLegacyJWT }
  }

  const encoder = new TextEncoder();
  const secretKey = encoder.encode(JWT_SECRET);

  try {
    await jose.jwtVerify(jwt, secretKey);
  } catch (e) {
    logInternal('main', 'error', 'Symmetric Legacy JWT verification error', e);
    return { code: RequestErrors.InvalidLegacyJWT }
  }
  return null
}

async function isValidJWT(jwt: string): Promise<AuthFailure | null> {
  if (!LOCAL_JWKS) {
    logInternal('main', 'error', 'JWKS not available for ES256/RS256 token verification')
    return { code: RequestErrors.InvalidAsymmetricJWT }
  }

  try {
    await jose.jwtVerify(jwt, LOCAL_JWKS);
  } catch (e) {
    logInternal('main', 'error', 'Asymmetric JWT verification error', e);
    return { code: RequestErrors.InvalidAsymmetricJWT }
  }

  return null
}

/**
 * Verify JWT token, handling both legacy (HS256) and newer (ES256/RS256) algorithms
 *
 * This function automatically detects the algorithm used in the token and applies
 * the appropriate verification method:
 * - HS256: Uses JWT_SECRET (symmetric key)
 * - ES256/RS256: Uses JWKS endpoint (asymmetric public keys)
 *
 * This fix ensures compatibility with both legacy tokens and newer asymmetric tokens,
 * resolving the "Key for the ES256 algorithm must be of type CryptoKey" error.
 *
 * @param jwt - The JWT token string to verify
 * @returns Authentication failure details, or null when verification succeeds
 */
async function isValidHybridJWT(jwt: string): Promise<AuthFailure | null> {
  let jwtAlgorithm: string | undefined
  try {
    jwtAlgorithm = jose.decodeProtectedHeader(jwt).alg
  } catch (e) {
    logInternal('main', 'error', 'JWT format error', e)
    return {
      code: RequestErrors.InvalidTokenFormat,
      message: 'Invalid JWT format',
    }
  }

  if (typeof jwtAlgorithm !== 'string' || !jwtAlgorithm) {
    return {
      code: RequestErrors.InvalidTokenFormat,
      message: 'Invalid JWT format',
    }
  }

  if (jwtAlgorithm === 'HS256') {
    logInternal('main', 'info', `Legacy token type detected, attempting ${jwtAlgorithm} verification.`)

    return await isValidLegacyJWT(jwt)
  }

  if (jwtAlgorithm === 'ES256' || jwtAlgorithm === 'RS256') {
    return await isValidJWT(jwt)
  }

  return {
    code: RequestErrors.UnsupportedTokenAlgorithm,
    message: `Unsupported JWT algorithm ${jwtAlgorithm}`,
  }
}

Deno.serve({ onError }, async (req: Request) => {
  const start = performance.now()
  const requestId = crypto.randomUUID()
  const url = new URL(req.url)
  const { pathname } = url
  const path_parts = pathname.split('/')
  const service_name = path_parts[1]

  // Every response this handler returns goes through logResponse, so each request
  // gets exactly one record. Thrown errors are answered by onError instead.
  const logResponse = (response: Response, executionId?: string): Response => {
    try {
      emitLog({
        stream: 'request',
        timestamp: new Date().toISOString(),
        msg: `${req.method} ${pathname} ${response.status}`,
        metadata: {
          // Omitted for the bare root path; Vector then stores null.
          function_id: service_name || undefined,
          request_id: requestId,
          execution_id: executionId,
          request: { method: req.method, pathname },
          response: { status_code: response.status },
          execution_time_ms: Math.round(performance.now() - start),
        },
      })
    } catch (error) {
      logInternal('main', 'error', 'main worker failed to emit request log', error)
    }
    return response
  }

  const isPublicProfileImage =
    req.method === 'GET' &&
    service_name === 'community-profile-image' &&
    /^\/community-profile-image\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pathname)

  const isPublicGalleryImage =
    req.method === 'GET' &&
    service_name === 'community-gallery-image' &&
    /^\/community-gallery-image\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pathname)

  if (
    req.method !== 'OPTIONS' &&
    VERIFY_JWT &&
    !isPublicProfileImage &&
    !isPublicGalleryImage
  ) {
    const token = getAuthToken(req)
    if (typeof token !== 'string') {
      return logResponse(getAuthErrorResponse(token))
    }
    const authFailure = await isValidHybridJWT(token)
    if (authFailure) {
      return logResponse(getAuthErrorResponse(authFailure))
    }
  }

  if (!service_name || service_name === 'main') {
    return logResponse(
      getFunctionErrorResponse({
        code: RequestErrors.NotFound,
        message: 'Requested function was not found',
        status: 404,
      })
    )
  }

  const servicePath = `/home/deno/functions/${service_name}`

  try {
    const serviceInfo = await Deno.stat(servicePath)
    if (!serviceInfo.isDirectory) {
      return logResponse(
        getFunctionErrorResponse({
          code: RequestErrors.NotFound,
          message: 'Requested function was not found',
          status: 404,
        })
      )
    }
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      return logResponse(
        getFunctionErrorResponse({
          code: RequestErrors.NotFound,
          message: 'Requested function was not found',
          status: 404,
        })
      )
    }
    logInternal('main', 'error', 'function dispatch failed', e)
    return logResponse(
      getFunctionErrorResponse({
        code: RequestErrors.BootError,
        message: 'Function failed to start (please check logs)',
        status: 503,
      })
    )
  }

  const memoryLimitMb = 256
  // Keep the wall clock above the 150s request idle timeout configured in Compose.
  const workerTimeoutMs = 400_000
  const requestAbsentTimeoutMs = 60_000
  const noModuleCache = false
  // Using a common Import Map for all functions
  // to use a scope 'deno.json' it must be dinamically resolved base on the 'service_name'
  const importMapPath = `/home/deno/functions/deno.jsonc`
  // SUPABASE_FUNCTION_SLUG is listed after the container env snapshot so
  // nothing in it can shadow the value, and it is per-request because only this
  // worker knows which function the request resolved to.
  const allowedEnv = FUNCTION_ENV_ALLOWLIST[service_name] ?? COMMON_FUNCTION_ENV
  const envVarsObj = Object.fromEntries(
    allowedEnv.flatMap((name) => {
      const value = Deno.env.get(name)
      return value === undefined ? [] : [[name, value]]
    }),
  )
  envVarsObj.SUPABASE_FUNCTION_SLUG = service_name
  const envVars = Object.keys(envVarsObj).map((k) => [k, envVarsObj[k]])

  let executionId: string | undefined

  const callWorker = async (req: Request, retriesLeft = MAX_WORKER_RETRIES): Promise<Response> => {
    executionId = undefined
    // Preserve the body before fetch() can consume it, even on a failed attempt.
    // Must run before `new Request(req)` below, which takes over the body.
    // The unread retry branch can buffer the entire body in main-worker memory,
    // even when the first attempt succeeds.
    const retryReq = retriesLeft > 0 ? req.clone() : null

    try {
      const worker = await EdgeRuntime.userWorkers.create({
        servicePath,
        memoryLimitMb,
        workerTimeoutMs,
        context: { supervisor: { requestAbsentTimeoutMs } },
        noModuleCache,
        importMapPath,
        envVars,
      })
      executionId = worker.key
      // Gateway-minted internal JWT is for this router only; never expose it to user functions.
      const userReq = new Request(req)
      userReq.headers.delete('sb-api-key')
      EdgeRuntime.applySupabaseTag(req, userReq)
      return handleWorkerResponse(await worker.fetch(userReq))
    } catch (e) {
      // Retirement rejects before dispatch, so user code has not run yet.
      if (e instanceof Deno.errors.WorkerAlreadyRetired && retryReq) {
        logInternal('main', 'warning', `${service_name}: worker retired before dispatch; retrying (${retriesLeft} left)`)
        // Request.clone() does not copy the tag that connects streaming to the client.
        EdgeRuntime.applySupabaseTag(req, retryReq)
        return await callWorker(retryReq, retriesLeft - 1)
      }

      logInternal('main', 'error', 'function dispatch failed', e)
      return getFunctionErrorResponse(resolveRuntimeError(e))
    }
  }

  let response: Response
  try {
    response = await callWorker(req)
  } catch (error) {
    // Also account for preparation failures outside callWorker's inner try.
    logInternal('main', 'error', 'request preparation failed', error)
    response = getFunctionErrorResponse(resolveRuntimeError(error))
  }

  // user_workers.js constructs a new Response before returning it.
  // Its headers are mutable; a response/body rebuild is unnecessary.
  if (executionId) {
    response.headers.set('x-deno-execution-id', executionId)
    const exposed = (response.headers.get('Access-Control-Expose-Headers') ?? '')
      .split(',').map((name) => name.trim()).filter(Boolean)
    if (!exposed.some((name) => name.toLowerCase() === 'x-deno-execution-id')) {
      exposed.push('x-deno-execution-id')
    }
    response.headers.set('Access-Control-Expose-Headers', exposed.join(', '))
  }

  return logResponse(response, executionId)
})
