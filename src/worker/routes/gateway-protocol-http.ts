/** Gateway protocol request auth, CORS, error, and response helpers. */
/** Shared OpenAI-compatible gateway error, auth, upstream call, and streaming protocol conversion helpers. */
import { type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'

import { type CanonicalRequest } from '../cloudflare/ai-gateway-models'
import { verifyGatewayKey, type GatewayKeyAuth } from '../cloudflare/ai-gateway-keys'

import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'

export const MAX_BODY_BYTES = 512 * 1024

export const MAX_ATTEMPTS = 3

export class OpenAiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly type: string,
    readonly code: string,
    readonly param: string | null = null,
  ) {
    super(message)
  }
}

export function errorCodeOf(error: unknown): { status: number; type: string; code: string; message: string; param: string | null } {
  if (error instanceof OpenAiError) {
    return { status: error.status, type: error.type, code: error.code, message: error.message, param: error.param }
  }
  if (error instanceof ApiError) {
    const status = error.status >= 400 && error.status < 600 ? error.status : 500
    return {
      status,
      type: status === 400 || status === 413 ? 'invalid_request_error' : status === 429 ? 'rate_limit_error' : 'api_error',
      code: error.code,
      message: error.message,
      param: null,
    }
  }
  return { status: 500, type: 'api_error', code: 'internal', message: 'The gateway failed to complete the request', param: null }
}

export function retryAfterSeconds(): string {
  const now = Date.now()
  const next = new Date(now)
  next.setUTCHours(24, 0, 0, 0)
  return String(Math.max(1, Math.ceil((next.getTime() - now) / 1000)))
}

export function metaHeaders(requestId: string, status: number): Record<string, string> {
  const headers: Record<string, string> = { 'x-request-id': requestId }
  if (status === 429) headers['retry-after'] = retryAfterSeconds()
  return headers
}

export function openAiJson(body: unknown, status = 200, extra: Record<string, string> = {}, requestId = ''): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(requestId ? metaHeaders(requestId, status) : {}),
      ...extra,
    },
  })
}

export function openAiError(error: unknown, extra: Record<string, string> = {}, requestId = ''): Response {
  const mapped = errorCodeOf(error)
  return openAiJson(
    { error: { message: mapped.message, type: mapped.type, code: mapped.code, param: mapped.param } },
    mapped.status,
    extra,
    requestId,
  )
}

export function requestOrigin(c: Context<AppBindings>): string | null {
  const origin = c.req.header('origin')
  return origin && origin.trim() ? origin.trim() : null
}

export function originAllowed(c: Context<AppBindings>): boolean {
  const origin = requestOrigin(c)
  if (!origin) return true
  const allowed = new Set<string>()
  allowed.add(new URL(c.req.url).origin)
  if (c.env.PUBLIC_URL) {
    try { allowed.add(new URL(c.env.PUBLIC_URL).origin) } catch { /* ignore a malformed deployment URL */ }
  }
  try {
    const url = new URL(origin)
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1') return true
  } catch { return false }
  return allowed.has(origin)
}

export function corsHeaders(c: Context<AppBindings>): Record<string, string> {
  const origin = requestOrigin(c)
  return {
    'access-control-allow-origin': origin ?? '*',
    'access-control-allow-headers': 'authorization, content-type, openai-organization, openai-beta, x-request-id',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-max-age': '86400',
    'access-control-expose-headers': 'x-request-id, retry-after',
    vary: 'Origin',
  }
}

export function callerAddress(c: Context<AppBindings>): string {
  return (c.req.header('cf-connecting-ip')
    ?? c.req.header('x-forwarded-for')?.split(',')[0]
    ?? '').trim() || 'unknown'
}

export async function noteAuthFailure(c: Context<AppBindings>): Promise<void> {
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{
      key: `gateway-auth:ip:${callerAddress(c)}`,
      maxAttempts: 10,
      windowMs: 60_000,
      lockMs: 60_000,
    }]),
    'Too many failed gateway authentication attempts',
  )
}

export async function authenticate(c: Context<AppBindings>): Promise<GatewayKeyAuth> {
  if (!originAllowed(c)) {
    throw new OpenAiError(403, 'This origin is not allowed to use the gateway', 'permission_error', 'origin_not_allowed')
  }
  const header = c.req.header('authorization') ?? ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  if (!match) {
    await noteAuthFailure(c)
    throw new OpenAiError(401, 'Missing bearer key', 'authentication_error', 'invalid_api_key')
  }
  const key = await verifyGatewayKey(c.env, match[1].trim())
  if (!key) {
    await noteAuthFailure(c)
    throw new OpenAiError(401, 'Invalid or revoked gateway key', 'authentication_error', 'invalid_api_key')
  }
  return key
}

export async function readBody(c: Context<AppBindings>): Promise<Record<string, unknown>> {
  const text = await c.req.text()
  if (text.length > MAX_BODY_BYTES) throw new ApiError(413, 'payload_too_large', 'The request body is too large')
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw ApiError.badRequest('The request body is not valid JSON') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw ApiError.badRequest('The request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

export function upstreamBody(request: CanonicalRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.workerModel,
    messages: request.messages,
    stream: request.stream,
  }
  if (request.temperature !== undefined) body.temperature = request.temperature
  if (request.topP !== undefined) body.top_p = request.topP
  if (request.presencePenalty !== undefined) body.presence_penalty = request.presencePenalty
  if (request.frequencyPenalty !== undefined) body.frequency_penalty = request.frequencyPenalty
  if (request.tools !== undefined) body.tools = request.tools
  if (request.toolChoice !== undefined) body.tool_choice = request.toolChoice
  if (request.stop !== undefined) body.stop = request.stop
  if (request.seed !== undefined) body.seed = request.seed
  if (request.n !== 1) body.n = request.n
  if (request.parallelToolCalls !== undefined) body.parallel_tool_calls = request.parallelToolCalls
  if (request.logprobs !== undefined) body.logprobs = request.logprobs
  if (request.topLogprobs !== undefined) body.top_logprobs = request.topLogprobs
  if (request.responseFormat !== undefined) body.response_format = request.responseFormat
  if (request.user !== undefined) body.user = request.user
  if (request.metadata !== undefined) body.metadata = request.metadata
  body.max_tokens = request.maxOutputTokens
  if (request.stream) body.stream_options = { include_usage: true }
  return body
}

export function isNeuronLimitError(text: string): boolean {
  return /4006|daily free allocation|neuron limit/i.test(text)
}

export function upstreamMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as { errors?: Array<{ message?: unknown }> }
    const first = parsed?.errors?.[0]?.message
    if (typeof first === 'string' && first) return first.slice(0, 300)
  } catch { /* not Cloudflare's JSON error envelope */ }
  return text.slice(0, 300)
}

export function classifyUpstream(status: number, text: string): 'auth' | 'exhausted' | 'cooling' | 'client' {
  if (status === 401) return 'auth'
  if (status === 403) {
    // Cloudflare also answers 403 for a model capability the account's token cannot change
    // ("This model doesn't support JSON Schema"). That is a client error, not a broken credential.
    if (/AiError|doesn't support|does not support|not supported|JSON Schema|json_schema|model.*not/i.test(text)) {
      return 'client'
    }
    return 'auth'
  }
  if (status === 429 || isNeuronLimitError(text)) return 'exhausted'
  if (status >= 500 || status === 408) return 'cooling'
  return 'client'
}
