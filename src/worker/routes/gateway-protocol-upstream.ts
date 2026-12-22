import { MAX_ATTEMPTS, classifyUpstream, openAiJson, upstreamBody, upstreamMessage } from './gateway-protocol-http'
/** Gateway protocol upstream account calls, usage stats, finalization, and logging. */
/** Shared OpenAI-compatible gateway error, auth, upstream call, and streaming protocol conversion helpers. */
import { type Context } from 'hono'
import type { AppBindings, Env } from '../env'
import { ApiError } from '../lib/errors'
import { cfFetchRaw } from '../cloudflare/cf-api'
import { estimateNeurons } from '../cloudflare/pricing'
import { estimatePromptTokens, type CanonicalRequest } from '../cloudflare/ai-gateway-models'
import { addKeyUsage, type GatewayKeyAuth } from '../cloudflare/ai-gateway-keys'
import { gatewayDay, gatewayLimit, markAccountFailure, markAccountSelected, markAccountSuccess, reserveNeurons, selectGatewayAccount, setAccountStatus, settleNeurons } from '../cloudflare/ai-gateway-quota'
import { insertGatewayRequest, type GatewayRequestInput } from '../cloudflare/ai-gateway-log'
import { gatewayHeadersForAccount } from '../cloudflare/ai-gateway-routing'

import type { LoadedAccount } from '../cloudflare/accounts'

export interface Acquired {
  account: LoadedAccount
  reserved: number
}

export async function acquireAccount(
  env: Env,
  userId: string,
  model: string,
  reserve: number,
  limit: number,
  skip: Set<string>,
): Promise<Acquired | null> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const candidate = await selectGatewayAccount(env, userId, skip, reserve, limit)
    if (!candidate) return null
    const reservation = await reserveNeurons(env, userId, candidate.account.row.id, model, reserve, limit)
    if (reservation.ok) {
      await markAccountSelected(env, userId, candidate.account.row.id)
      return { account: candidate.account, reserved: reserve }
    }
    skip.add(candidate.account.row.id)
    if (reservation.reason === 'exhausted') {
      await setAccountStatus(env, userId, candidate.account.row.id, 'exhausted_today')
    }
  }
  return null
}

export interface UpstreamOutcome {
  response: Response
  acquired: Acquired
}

export async function callUpstream(
  c: Context<AppBindings>,
  request: CanonicalRequest,
  reserve: number,
  limit: number,
  skip: Set<string>,
  userId: string,
): Promise<UpstreamOutcome | { failure: 'no_account' | 'upstream'; upstreamStatus?: number; message?: string }> {
  let lastStatus: number | undefined
  let lastMessage = 'All eligible accounts failed'
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const acquired = await acquireAccount(c.env, userId, request.alias, reserve, limit, skip)
    if (!acquired) return { failure: 'no_account' }
    const cfId = acquired.account.row.cf_account_id
    if (!cfId) {
      skip.add(acquired.account.row.id)
      await markAccountFailure(c.env, userId, acquired.account.row.id, 'auth_error', 'missing_cf_account_id')
      continue
    }
    let response: Response
    try {
      const routingHeaders = await gatewayHeadersForAccount(c.env, userId, acquired.account.row.id)
      response = await cfFetchRaw(acquired.account.auth, `/accounts/${encodeURIComponent(cfId)}/ai/v1/chat/completions`, {
        method: 'POST',
        body: upstreamBody(request),
        timeoutMs: request.stream ? 600_000 : 300_000,
        headers: { Accept: request.stream ? 'text/event-stream' : 'application/json', ...routingHeaders },
      })
    } catch (error) {
      if (error instanceof ApiError && error.code === 'cloudflare_not_configured') {
        lastStatus = 401
        lastMessage = error.message
        await markAccountFailure(c.env, userId, acquired.account.row.id, 'auth_error', 'missing_credentials')
        skip.add(acquired.account.row.id)
        continue
      }
      lastStatus = 502
      lastMessage = (error as Error)?.message ?? 'The upstream request failed'
      await markAccountFailure(c.env, userId, acquired.account.row.id, 'cooling', 'upstream_timeout')
      skip.add(acquired.account.row.id)
      continue
    }
    if (response.ok) return { response, acquired }
    lastStatus = response.status
    const rawError = await response.text()
    lastMessage = upstreamMessage(rawError)
    const kind = classifyUpstream(response.status, rawError)
    if (kind === 'client') {
      // The account is healthy; the request was not something the model can serve. Do not cool the
      // account down for a client error.
      return { failure: 'upstream', upstreamStatus: response.status, message: lastMessage || 'Cloudflare refused the request' }
    }
    if (kind === 'auth') {
      await markAccountFailure(c.env, userId, acquired.account.row.id, 'auth_error', 'upstream_auth')
    } else if (kind === 'exhausted') {
      await setAccountStatus(c.env, userId, acquired.account.row.id, 'exhausted_today', Date.now(), 0, 'upstream_neuron_limit')
    } else {
      await markAccountFailure(c.env, userId, acquired.account.row.id, 'cooling', `upstream_${response.status}`)
    }
    skip.add(acquired.account.row.id)
  }
  return { failure: 'upstream', upstreamStatus: lastStatus, message: lastMessage }
}

export interface Usage {
  prompt: number
  completion: number
  total: number
  /** Cloudflare's OpenAI-compatible endpoint reports the billed neurons alongside the token counts. */
  neurons?: number
}

export function readUsage(value: unknown): Usage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const prompt = typeof record.prompt_tokens === 'number' ? record.prompt_tokens : 0
  const completion = typeof record.completion_tokens === 'number' ? record.completion_tokens : 0
  const total = typeof record.total_tokens === 'number' ? record.total_tokens : prompt + completion
  const neurons = typeof record.neurons === 'number' && Number.isFinite(record.neurons) ? record.neurons : undefined
  return { prompt, completion, total, ...(neurons !== undefined ? { neurons } : {}) }
}

export function completionText(parsed: Record<string, unknown>): string {
  const choices = Array.isArray(parsed.choices) ? parsed.choices : []
  const message = choices[0] && typeof choices[0] === 'object' && !Array.isArray(choices[0])
    ? (choices[0] as Record<string, unknown>).message
    : null
  if (!message || typeof message !== 'object' || Array.isArray(message)) return ''
  const content = (message as Record<string, unknown>).content
  return typeof content === 'string' ? content : ''
}

export function fallbackUsage(request: CanonicalRequest, text: string): Usage {
  const prompt = estimatePromptTokens(request)
  const completion = Math.max(1, Math.ceil(text.length / 3))
  return { prompt, completion, total: prompt + completion }
}

export interface FinalizeInput {
  request: CanonicalRequest
  acquired: Acquired
  at: number
  started: number
  usage: Usage | null
  status: GatewayRequestInput['status']
  httpStatus: number
  upstreamStatus?: number | null
  errorCode?: string | null
  requestId: string
}

export async function finalize(
  env: Env,
  key: GatewayKeyAuth,
  input: FinalizeInput,
): Promise<void> {
  const { request, acquired, at, started, usage, requestId } = input
  const day = gatewayDay(at)
  const limit = gatewayLimit(env)
  const actual = usage
    ? Math.max(
        1,
        usage.neurons !== undefined
          ? Math.ceil(usage.neurons)
          : estimateNeurons(request.workerModel, usage.prompt, usage.completion),
      )
    : 0
  if (usage) {
    await settleNeurons(env, key.userId, acquired.account.row.id, request.alias, acquired.reserved, actual, limit, at)
    await addKeyUsage(env, key.id, key.userId, day, actual, usage.total)
    if (input.status === 'success') await markAccountSuccess(env, key.userId, acquired.account.row.id, at)
  }
  await insertGatewayRequest(env, {
    id: requestId,
    userId: key.userId,
    keyId: key.id,
    accountId: acquired.account.row.id,
    day,
    format: request.format,
    stream: request.stream,
    model: request.alias,
    status: input.status,
    httpStatus: input.httpStatus,
    upstreamStatus: input.upstreamStatus ?? null,
    reservedNeurons: acquired.reserved,
    actualNeurons: actual,
    promptTokens: usage?.prompt ?? 0,
    completionTokens: usage?.completion ?? 0,
    durationMs: at - started,
    errorCode: input.errorCode ?? null,
    now: at,
  })
}

export interface FailureMeta {
  format: GatewayRequestInput['format']
  model: string
  stream: boolean
}

export function logGatewayFailure(
  env: Env,
  key: GatewayKeyAuth,
  requestId: string,
  meta: FailureMeta,
  status: GatewayRequestInput['status'],
  httpStatus: number,
  code: string | null,
  started: number,
): void {
  void insertGatewayRequest(env, {
    id: requestId,
    userId: key.userId,
    keyId: key.id,
    accountId: '',
    day: gatewayDay(),
    format: meta.format,
    stream: meta.stream,
    model: meta.model,
    status,
    httpStatus,
    reservedNeurons: 0,
    actualNeurons: 0,
    promptTokens: 0,
    completionTokens: 0,
    durationMs: Date.now() - started,
    errorCode: code,
  }).catch(() => undefined)
}

export function logFailure(
  env: Env,
  key: GatewayKeyAuth,
  request: CanonicalRequest | null,
  status: GatewayRequestInput['status'],
  httpStatus: number,
  code: string | null,
  started: number,
  requestId: string,
): void {
  logGatewayFailure(env, key, requestId, {
    format: request?.format ?? 'chat',
    model: request?.alias ?? '',
    stream: request?.stream ?? false,
  }, status, httpStatus, code, started)
}

export function chatResponse(parsed: Record<string, unknown>, request: CanonicalRequest, cors: Record<string, string>, requestId: string): Response {
  return openAiJson({ ...parsed, model: request.alias }, 200, cors, requestId)
}

export function responsesResponse(
  parsed: Record<string, unknown>,
  request: CanonicalRequest,
  requestId: string,
  usage: Usage,
): Record<string, unknown> {
  const created = Math.floor(Date.now() / 1000)
  const message = (Array.isArray(parsed.choices) ? parsed.choices[0] : null) as Record<string, unknown> | null
  const body = message && typeof message === 'object' ? message.message as Record<string, unknown> | undefined : undefined
  const text = body && typeof body.content === 'string' ? body.content : ''
  const calls = body && Array.isArray(body.tool_calls) ? body.tool_calls : []
  const output: Record<string, unknown>[] = []
  if (text) {
    output.push({
      type: 'message',
      id: `msg_${requestId}`,
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }],
    })
  }
  for (const call of calls) {
    const record = call as Record<string, unknown>
    const fn = record.function as Record<string, unknown> | undefined
    if (!fn || typeof fn.name !== 'string') continue
    output.push({
      type: 'function_call',
      id: typeof record.id === 'string' ? record.id : `call_${requestId}`,
      call_id: typeof record.id === 'string' ? record.id : `call_${requestId}`,
      name: fn.name,
      arguments: typeof fn.arguments === 'string' ? fn.arguments : '{}',
      status: 'completed',
    })
  }
  if (output.length === 0) {
    output.push({ type: 'message', id: `msg_${requestId}`, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: '', annotations: [] }] })
  }
  return {
    id: `resp_${requestId}`,
    object: 'response',
    created_at: created,
    completed_at: created,
    status: 'completed',
    error: null,
    incomplete_details: null,
    model: request.alias,
    instructions: request.instructions ?? null,
    metadata: request.metadata ?? {},
    max_output_tokens: request.maxOutputTokens,
    parallel_tool_calls: request.parallelToolCalls ?? true,
    previous_response_id: request.previousResponseId ?? null,
    store: request.store,
    truncation: request.truncation ?? 'disabled',
    temperature: request.temperature ?? 1,
    top_p: request.topP ?? 1,
    tools: request.tools ?? [],
    tool_choice: request.toolChoice ?? 'auto',
    output,
    usage: {
      input_tokens: usage.prompt,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: usage.completion,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: usage.total,
    },
  }
}
