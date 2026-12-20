/**
 * Shared plumbing for the OpenAI-compatible Workers AI routes: body readers, account selection and
 * failover, upstream calls wrapped in the per-reader neuron reservation, and the error mappers the
 * chat and media handlers answer with.
 */
import type { Context } from 'hono'
import type { AppBindings, Env } from '../../env'
import { ApiError } from '../../lib/errors'
import { isValidId } from '../../lib/id'
import {
  accountHasFeature,
  loadAccount,
  loadActiveAccounts,
  type LoadedAccount,
} from '../../cloudflare/accounts'
import { cfFetchRaw } from '../../cloudflare/cf-api'
import { estimateNeurons } from '../../cloudflare/pricing'
import {
  QUOTA_LIMITS,
  getQuotaForAccount,
  setExhausted,
} from '../../cloudflare/quota'
import { reserveNeurons, settleNeurons } from '../../cloudflare/ai-gateway-quota'

export const AI_DAILY_NEURON_LIMIT = QUOTA_LIMITS.ai_neurons

const MAX_MODEL_CHARS = 200
const MAX_CHAT_MESSAGES = 200
const MAX_CHAT_CONTENT_CHARS = 100_000
export const MAX_CHAT_TOKENS = 32_768
export const MAX_PROMPT_CHARS = 10_000
export const MAX_IMAGE_INPUT_CHARS = 16_000_000
export const MAX_TTS_CHARS = 10_000
export const MAX_TRANSLATION_CHARS = 10_000
const MAX_ACCOUNT_ID_CHARS = 64

export const NON_STREAM_TIMEOUT_MS = 300_000
export const STREAM_TIMEOUT_MS = 600_000
export const HEARTBEAT_DELAY_MS = 15_000
export const HEARTBEAT_INTERVAL_MS = 10_000

export const MAX_ERROR_CHARS = 300

/** Cloudflare model ids look like `@cf/meta/llama-3.1-8b-instruct`; nothing else may enter a path. */
const MODEL_ID_RE = /^[A-Za-z0-9@][A-Za-z0-9@/._:-]*$/

const CHAT_ROLES = new Set(['system', 'user', 'assistant'])

/** The 64x64 white mask SDXL's image-to-image mode requires; a full-white mask allows every pixel to change. */
export const WHITE_MASK_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKUlEQVR4nO3MQREAAAwCIPuX1hD77SAA6VEEAoFAIBAIBAKBQCAQfA8Gpwvw4pr3blgAAAAASUVORK5CYII='

export interface ChatUsage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

interface UpstreamFailure {
  status: number
  body: string
}

type AttemptOutcome<T> =
  | { ok: true; value: T; neurons?: number }
  | { ok: false; failure: UpstreamFailure }

/** One chat request's reservation: prompt characters over four, plus the largest reply it may ask for. */
export function chatReservation(model: string, messages: readonly ChatMessage[], maxTokens: number): number {
  const promptTokens = Math.ceil(messages.reduce((sum, message) => sum + message.content.length, 0) / 4)
  return Math.min(AI_DAILY_NEURON_LIMIT, estimateNeurons(model, promptTokens, maxTokens))
}

// ---------------------------------------------------------------------------------------------
// Request parsing
// ---------------------------------------------------------------------------------------------

export async function readJsonBody(c: Context<AppBindings>): Promise<Record<string, unknown>> {
  const value: unknown = await c.req.json().catch(() => null)
  const record = asRecord(value)
  if (!record) throw ApiError.badRequest('A JSON object body is required')
  return record
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function readAccountId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw ApiError.badRequest('accountId must be a string')
  const id = value.trim()
  if (!id || id === 'auto') return undefined
  if (id.length > MAX_ACCOUNT_ID_CHARS || !isValidId(id)) {
    throw ApiError.badRequest('accountId is not a valid account id')
  }
  return id
}

export function readModel(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('model is required')
  const model = value.trim()
  if (!model || model.length > MAX_MODEL_CHARS || !MODEL_ID_RE.test(model) || model.includes('..')) {
    throw ApiError.badRequest('model is not a valid Cloudflare model id')
  }
  return model
}

export function readText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0) throw ApiError.badRequest(`${field} is required`)
  if (value.length > max) throw ApiError.tooLarge(`${field} is too long`)
  return value
}

export function readOptionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be a string`)
  const text = value.trim()
  if (!text) return undefined
  if (text.length > max) throw ApiError.tooLarge(`${field} is too long`)
  return text
}

export function readOptionalNumber(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw ApiError.badRequest(`${field} must be a number`)
  }
  if (value < min || value > max) throw ApiError.badRequest(`${field} is out of range`)
  return value
}

export function readChatMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ApiError.badRequest('messages must be a non-empty array')
  }
  if (value.length > MAX_CHAT_MESSAGES) {
    throw ApiError.badRequest(`messages cannot exceed ${MAX_CHAT_MESSAGES} entries`)
  }
  return value.map((entry, index) => {
    const record = asRecord(entry)
    if (!record) throw ApiError.badRequest(`messages[${index}] must be an object`)
    const role = record.role
    if (typeof role !== 'string' || !CHAT_ROLES.has(role)) {
      throw ApiError.badRequest(`messages[${index}].role must be system, user or assistant`)
    }
    const content = record.content
    if (typeof content !== 'string') {
      throw ApiError.badRequest(`messages[${index}].content must be a string`)
    }
    if (content.length > MAX_CHAT_CONTENT_CHARS) {
      throw ApiError.tooLarge(`messages[${index}].content is too long`)
    }
    return { role: role as ChatMessage['role'], content }
  })
}

// ---------------------------------------------------------------------------------------------
// Account selection
// ---------------------------------------------------------------------------------------------

function hasUsableAuth(account: LoadedAccount): boolean {
  return account.auth.auth_type === 'token'
    ? Boolean(account.auth.api_token)
    : Boolean(account.auth.api_key && account.auth.email)
}

async function usableAiAccounts(
  env: Env,
  userId: string,
  skip: Set<string>,
): Promise<LoadedAccount[]> {
  return (await loadActiveAccounts(env, userId)).filter(({ row }) => (
    !skip.has(row.id)
    && Boolean(row.cf_account_id)
    && accountHasFeature(row, 'ai')
  )).filter(hasUsableAuth)
}

export async function selectAiAccount(
  env: Env,
  userId: string,
  skip: Set<string>,
): Promise<LoadedAccount | null> {
  const accounts = await usableAiAccounts(env, userId, skip)
  const available: Array<{ account: LoadedAccount; used: number }> = []
  for (const account of accounts) {
    const quota = await getQuotaForAccount(env, userId, account.row.id, 'ai_neurons')
    if (quota?.exhausted === 1) continue
    const used = quota?.count ?? 0
    if (used >= AI_DAILY_NEURON_LIMIT) continue
    available.push({ account, used })
  }
  available.sort((left, right) => (
    left.used - right.used
    || left.account.row.created_at - right.account.row.created_at
    || left.account.row.id.localeCompare(right.account.row.id)
  ))
  return available[0]?.account ?? null
}

/** Whether the reader has an AI account at all, as opposed to one whose allowance is spent. */
export async function hasAiAccount(env: Env, userId: string): Promise<boolean> {
  return (await usableAiAccounts(env, userId, new Set())).length > 0
}

export async function loadRequestedAccount(env: Env, userId: string, id: string): Promise<LoadedAccount> {
  const account = await loadAccount(env, userId, id)
  if (account.row.is_active !== 1) throw ApiError.notFound('That Cloudflare account is not active')
  if (!accountHasFeature(account.row, 'ai')) throw ApiError.badRequest('That account does not have AI enabled')
  if (!account.row.cf_account_id) throw ApiError.badRequest('That account has no Cloudflare account id')
  if (!hasUsableAuth(account)) throw ApiError.badRequest('That account has no Cloudflare credential')
  return account
}

/** An explicit account is either used or refused; only the automatic choice may rotate. */
export async function chooseAiAccount(
  env: Env,
  userId: string,
  accountId: string | undefined,
  skip: Set<string>,
): Promise<LoadedAccount | null> {
  if (accountId) return skip.size > 0 ? null : await loadRequestedAccount(env, userId, accountId)
  return await selectAiAccount(env, userId, skip)
}

export function accountPath(account: LoadedAccount, suffix: string): string {
  const id = account.row.cf_account_id
  if (!id) throw ApiError.badRequest('That account has no Cloudflare account id')
  return `/accounts/${encodeURIComponent(id)}${suffix}`
}

export function runPath(account: LoadedAccount, model: string): string {
  return accountPath(account, `/ai/run/${model}`)
}

export async function postJson(
  account: LoadedAccount,
  path: string,
  body: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return await cfFetchRaw(account.auth, path, {
    method: 'POST',
    body,
    timeoutMs,
    headers: { Accept: 'application/json', ...(extraHeaders ?? {}) },
    ...(signal ? { signal } : {}),
  })
}

// ---------------------------------------------------------------------------------------------
// Upstream errors and rotation
// ---------------------------------------------------------------------------------------------

export function isNeuronLimitError(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text)
    const record = asRecord(parsed)
    const errors = Array.isArray(parsed)
      ? parsed
      : record?.errors ?? asRecord(record?.result)?.errors
    if (Array.isArray(errors)) {
      const hit = errors.some((entry) => Number(asRecord(entry)?.code) === 4006)
      if (hit) return true
    }
  } catch {
    // Not JSON: the keyword check below is the fallback Cloudflare's prose still satisfies.
  }
  const lower = text.toLowerCase()
  return lower.includes('daily free allocation') || lower.includes('neuron limit')
}

export function extractCfError(raw: string): string {
  try {
    const parsed = asRecord(JSON.parse(raw))
    const errors = parsed?.errors
    if (Array.isArray(errors)) {
      const message = asRecord(errors[0])?.message
      if (typeof message === 'string' && message) return message.slice(0, MAX_ERROR_CHARS)
    }
    const errorMessage = asRecord(parsed?.error)?.message
    if (typeof errorMessage === 'string' && errorMessage) return errorMessage.slice(0, MAX_ERROR_CHARS)
    if (typeof parsed?.message === 'string' && parsed.message) return parsed.message.slice(0, MAX_ERROR_CHARS)
  } catch {
    // Plain text is still the upstream's answer.
  }
  const trimmed = raw.trim()
  return (trimmed || 'Cloudflare refused the request').slice(0, MAX_ERROR_CHARS)
}

function upstreamFailureError(failure: UpstreamFailure): ApiError {
  const message = extractCfError(failure.body)
  if (failure.status === 400 || failure.status === 413 || failure.status === 415 || failure.status === 422) {
    return new ApiError(
      failure.status,
      failure.status === 413 ? 'payload_too_large' : 'bad_request',
      message,
    )
  }
  if (failure.status === 429) return new ApiError(429, 'cloudflare_upstream', message)
  return new ApiError(502, 'cloudflare_upstream', message)
}

export function quotaExceededError(): ApiError {
  return new ApiError(
    429,
    'cloudflare_quota_exceeded',
    'All Cloudflare accounts have reached the daily AI neuron limit',
  )
}

export function notConfiguredError(): ApiError {
  return new ApiError(
    503,
    'cloudflare_not_configured',
    'No active Cloudflare account with AI enabled is available',
  )
}

/**
 * Run one request against the first usable account, and after a daily-limit refusal against the next.
 *
 * Any other refusal is the answer: rotating on a bad model id or a malformed body would hide a bug
 * from the caller and spend another account's allowance proving the same thing.
 */
export async function runWithAiAccount<T>(
  env: Env,
  userId: string,
  accountId: string | undefined,
  model: string,
  reserve: number,
  attempt: (account: LoadedAccount) => Promise<AttemptOutcome<T>>,
  firstAccount?: LoadedAccount,
): Promise<T> {
  const skip = new Set<string>()
  let next: LoadedAccount | null = firstAccount ?? null
  let lastFailure: UpstreamFailure | null = null
  for (;;) {
    const account = next ?? await chooseAiAccount(env, userId, accountId, skip)
    next = null
    if (!account) {
      if (lastFailure || await hasAiAccount(env, userId)) throw quotaExceededError()
      throw notConfiguredError()
    }
    skip.add(account.row.id)
    // Reserve before the upstream call so twenty concurrent requests cannot all pass the old
    // after-the-fact counter; settling releases the hold and records what was actually used.
    const reservation = await reserveNeurons(env, userId, account.row.id, model, reserve, AI_DAILY_NEURON_LIMIT)
    if (!reservation.ok) {
      lastFailure = { status: 429, body: 'daily neuron limit' }
      if (reservation.reason === 'exhausted') await setExhausted(env, userId, account.row.id, 'ai_neurons')
      continue
    }
    const outcome = await attempt(account).catch(async (error: unknown) => {
      await settleNeurons(env, userId, account.row.id, model, reserve, 0, AI_DAILY_NEURON_LIMIT)
      throw error
    })
    if (outcome.ok) {
      await settleNeurons(env, userId, account.row.id, model, reserve, outcome.neurons ?? reserve, AI_DAILY_NEURON_LIMIT)
      return outcome.value
    }
    await settleNeurons(env, userId, account.row.id, model, reserve, 0, AI_DAILY_NEURON_LIMIT)
    lastFailure = outcome.failure
    if (!isNeuronLimitError(outcome.failure.body)) throw upstreamFailureError(outcome.failure)
    await setExhausted(env, userId, account.row.id, 'ai_neurons')
  }
}
