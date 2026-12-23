// Derived from Xget (AGPL-3.0-only) src/utils/security.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.
import type { XgetConfig } from '../config'

// Browsers echo whatever a client asks for, so the allow list is explicit: the proxy's own token,
// upstream credentials, range reads and the conditional headers a download may carry.
export const XGET_ALLOWED_REQUEST_HEADERS: readonly string[] = [
  'accept',
  'accept-language',
  'anthropic-beta',
  'anthropic-dangerous-direct-browser-access',
  'anthropic-version',
  'api-key',
  'authorization',
  'cache-control',
  'content-type',
  'http-referer',
  'if-modified-since',
  'if-none-match',
  'openai-organization',
  'openai-project',
  'range',
  'x-api-key',
  'x-client-info',
  'x-goog-api-client',
  'x-goog-api-key',
  'x-requested-with',
  'x-stainless-arch',
  'x-stainless-lang',
  'x-stainless-os',
  'x-stainless-package-version',
  'x-stainless-retry-count',
  'x-stainless-runtime',
  'x-stainless-runtime-version',
  'x-stainless-timeout',
  'x-title',
  'x-xget-token',
]

function resolveAllowedRequestHeaders(request: Request): string {
  const requested = (request.headers.get('Access-Control-Request-Headers') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  return requested
    .filter((value) => XGET_ALLOWED_REQUEST_HEADERS.includes(value.toLowerCase()))
    .join(', ')
}

function resolveAllowedOrigin(request: Request, config: XgetConfig): string | null {
  const origin = request.headers.get('Origin')
  if (!origin) return null

  const allowedOrigins = config.SECURITY.ALLOWED_ORIGINS
  if (allowedOrigins.includes('*')) return '*'

  return allowedOrigins.includes(origin) ? origin : null
}

export function addCorsHeaders(
  headers: Headers,
  request: Request,
  config: XgetConfig,
  allowedMethods: readonly string[] = config.SECURITY.ALLOWED_METHODS,
): Headers {
  const allowedOrigin = resolveAllowedOrigin(request, config)
  if (!allowedOrigin) return headers

  headers.set('Access-Control-Allow-Origin', allowedOrigin)
  headers.set('Access-Control-Allow-Methods', allowedMethods.join(', '))

  const allowedHeaders = resolveAllowedRequestHeaders(request)
  if (allowedHeaders) headers.set('Access-Control-Allow-Headers', allowedHeaders)

  const vary = new Set(
    (headers.get('Vary') || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  )
  vary.add('Origin')
  headers.set('Vary', Array.from(vary).join(', '))

  return headers
}

export function addSecurityHeaders(
  headers: Headers,
  options: { contentSecurityPolicy?: boolean } = {},
): Headers {
  headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('X-XSS-Protection', '1; mode=block')
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  if (options.contentSecurityPolicy !== false) {
    headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; script-src 'none'")
  }
  headers.set('Permissions-Policy', 'interest-cohort=()')
  return headers
}

export function createErrorResponse(
  message: string,
  status: number,
  includeDetails = false,
): Response {
  const body = includeDetails
    ? JSON.stringify({ error: message, status, timestamp: new Date().toISOString() })
    : message

  return new Response(body, {
    status,
    headers: addSecurityHeaders(
      new Headers({ 'Content-Type': includeDetails ? 'application/json' : 'text/plain' }),
    ),
  })
}
