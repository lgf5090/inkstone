/**
 * `/api/cloudflare/v1/chat/completions`: message validation, account failover across the reader's
 * accounts, streaming SSE relay with heartbeats, and neuron settlement on the usage report.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import type { LoadedAccount } from '../../cloudflare/accounts'
import { gatewayHeadersForAccount } from '../../cloudflare/ai-gateway-routing'
import { createAuditLog } from '../../cloudflare/audit'
import { estimateNeurons } from '../../cloudflare/pricing'
import { incrementQuota, setExhausted } from '../../cloudflare/quota'
import { reserveNeurons, settleNeurons } from '../../cloudflare/ai-gateway-quota'
import {
  AI_DAILY_NEURON_LIMIT,
  MAX_CHAT_TOKENS,
  NON_STREAM_TIMEOUT_MS,
  STREAM_TIMEOUT_MS,
  HEARTBEAT_DELAY_MS,
  HEARTBEAT_INTERVAL_MS,
  type ChatUsage,
  type ChatMessage,
  chatReservation,
  readJsonBody,
  asRecord,
  readAccountId,
  readModel,
  readOptionalNumber,
  readChatMessages,
  hasAiAccount,
  chooseAiAccount,
  accountPath,
  postJson,
  isNeuronLimitError,
  extractCfError,
  quotaExceededError,
  notConfiguredError,
  runWithAiAccount,
} from './ai-v1-shared'

export const aiV1ChatRouter = new Hono<AppBindings>()

function readChatUsage(value: unknown): ChatUsage | null {
  const record = asRecord(value)
  if (!record) return null
  const details = asRecord(record.prompt_tokens_details)
  const read = (key: string): number | undefined => (
    typeof record[key] === 'number' ? record[key] as number : undefined
  )
  return {
    prompt_tokens: read('prompt_tokens'),
    completion_tokens: read('completion_tokens'),
    total_tokens: read('total_tokens'),
    ...(typeof details?.cached_tokens === 'number'
      ? { prompt_tokens_details: { cached_tokens: details.cached_tokens } }
      : {}),
  }
}

function neuronsForChat(model: string, usage: ChatUsage): number {
  return estimateNeurons(
    model,
    usage.prompt_tokens ?? 0,
    usage.completion_tokens ?? 0,
    usage.prompt_tokens_details?.cached_tokens ?? 0,
  )
}

function chatAuditDetail(rid: string, kind: string, usage: ChatUsage, neurons: number): string {
  return `[${rid}] ${kind} tokens: in=${usage.prompt_tokens ?? 0} out=${usage.completion_tokens ?? 0}`
    + ` total=${usage.total_tokens ?? 0} cached=${usage.prompt_tokens_details?.cached_tokens ?? 0}`
    + ` neurons=${neurons}`
}

function buildChatUpstreamBody(
  body: Record<string, unknown>,
  model: string,
  messages: ChatMessage[],
  stream: boolean,
): Record<string, unknown> {
  const upstream: Record<string, unknown> = { model, messages }
  for (const key of ['temperature', 'top_p', 'presence_penalty', 'frequency_penalty'] as const) {
    const value = body[key]
    if (value === undefined) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw ApiError.badRequest(`${key} must be a number`)
    }
    upstream[key] = value
  }
  if (body.max_tokens !== undefined) {
    const maxTokens = readOptionalNumber(body.max_tokens, 'max_tokens', 1, MAX_CHAT_TOKENS)
    if (maxTokens === undefined) throw ApiError.badRequest('max_tokens must be a number')
    upstream.max_tokens = Math.round(maxTokens)
  } else if (body.max_completion_tokens !== undefined) {
    const maxTokens = readOptionalNumber(body.max_completion_tokens, 'max_completion_tokens', 1, MAX_CHAT_TOKENS)
    if (maxTokens === undefined) throw ApiError.badRequest('max_completion_tokens must be a number')
    upstream.max_completion_tokens = Math.round(maxTokens)
  } else {
    upstream.max_tokens = 4096
  }
  if (stream) {
    upstream.stream = true
    upstream.stream_options = { include_usage: true }
  }
  return upstream
}

interface SseLine {
  done: boolean
  usage?: ChatUsage
  error: boolean
}

function inspectSseLine(line: string): SseLine {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return { done: false, error: false }
  const payload = trimmed.slice(5).trim()
  if (payload === '[DONE]') return { done: true, error: false }
  try {
    const parsed = asRecord(JSON.parse(payload))
    return {
      done: false,
      error: Boolean(parsed?.error),
      ...(parsed?.usage ? { usage: readChatUsage(parsed.usage) ?? undefined } : {}),
    }
  } catch {
    return { done: false, error: false }
  }
}

aiV1ChatRouter.post('/chat/completions', async (c) => {
  const userId = c.get('userId')
  const body = await readJsonBody(c)
  const model = readModel(body.model)
  const messages = readChatMessages(body.messages)
  const accountId = readAccountId(body.accountId)
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    throw ApiError.badRequest('stream must be a boolean')
  }
  const stream = body.stream === true
  const upstreamBody = buildChatUpstreamBody(body, model, messages, stream)
  const rid = newId().slice(0, 8)

  if (!stream) {
    const reserve = chatReservation(model, messages, typeof body.max_tokens === 'number' ? body.max_tokens : 1024)
    const completion = await runWithAiAccount(c.env, userId, accountId, model, reserve, async (account) => {
      const response = await postJson(
        account,
        accountPath(account, '/ai/v1/chat/completions'),
        upstreamBody,
        NON_STREAM_TIMEOUT_MS,
        undefined,
        await gatewayHeadersForAccount(c.env, userId, account.row.id),
      )
      if (!response.ok) {
        return { ok: false, failure: { status: response.status, body: await response.text() } }
      }
      const parsed = asRecord(await response.json().catch(() => null))
      if (!parsed) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned an unexpected completion body')
      const usage = readChatUsage(parsed.usage) ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
      const neurons = neuronsForChat(model, usage)
      await incrementQuota(c.env, userId, account.row.id, 'ai_neurons', neurons)
      await createAuditLog(
        c.env,
        userId,
        account.row.id,
        'ai_chat_completion',
        model,
        chatAuditDetail(rid, 'non-stream', usage, neurons),
        'success',
      )
      return {
        ok: true,
        neurons,
        value: {
          ...parsed,
          id: typeof parsed.id === 'string' && parsed.id ? parsed.id : `chatcmpl-${newId()}`,
          object: typeof parsed.object === 'string' && parsed.object ? parsed.object : 'chat.completion',
          model: typeof parsed.model === 'string' && parsed.model ? parsed.model : model,
          usage,
        } satisfies Record<string, unknown>,
      }
    })
    return c.json(completion)
  }

  const first = await chooseAiAccount(c.env, userId, accountId, new Set())
  if (!first) {
    const exhausted = await hasAiAccount(c.env, userId)
    throw exhausted ? quotaExceededError() : notConfiguredError()
  }
  const reserve = chatReservation(model, messages, typeof body.max_tokens === 'number' ? body.max_tokens : 1024)

  const encoder = new TextEncoder()
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const upstreamController = new AbortController()
  let readerGone = false
  let closed = false

  const onClientAbort = (): void => {
    readerGone = true
    upstreamController.abort()
  }
  if (c.req.raw.signal.aborted) onClientAbort()
  else c.req.raw.signal.addEventListener('abort', onClientAbort, { once: true })

  const write = async (chunk: string | Uint8Array): Promise<boolean> => {
    if (closed || readerGone) return false
    try {
      await writer.write(typeof chunk === 'string' ? encoder.encode(chunk) : chunk)
      return true
    } catch {
      readerGone = true
      upstreamController.abort()
      return false
    }
  }

  const sendEvent = async (payload: unknown): Promise<void> => {
    await write(`data: ${JSON.stringify(payload)}\n\n`)
  }

  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    try {
      await writer.close()
    } catch {
      // Already cancelled by the reader; nothing is left to close.
    }
  }

  const run = async (): Promise<void> => {
    let usedAccount: LoadedAccount | null = null
    let heldAccount: LoadedAccount | null = null
    let held = 0
    let usage: ChatUsage | null = null
    let seenDone = false
    let status: 'success' | 'error' = 'success'
    let interval: ReturnType<typeof setInterval> | null = null
    const stopHeartbeat = (): void => {
      clearTimeout(delay)
      if (interval !== null) clearInterval(interval)
      interval = null
    }
    const delay = setTimeout(() => {
      void write(': heartbeat\n\n')
      interval = setInterval(() => { void write(': heartbeat\n\n') }, HEARTBEAT_INTERVAL_MS)
    }, HEARTBEAT_DELAY_MS)

    try {
      let account: LoadedAccount | null = first
      const skip = new Set<string>()
      let response: Response | null = null
      while (!response) {
        if (!account) {
          status = 'error'
          await sendEvent({
            error: {
              message: 'All Cloudflare accounts have reached the daily AI neuron limit',
              type: 'quota_exceeded',
              code: 'cloudflare_quota_exceeded',
            },
          })
          await write('data: [DONE]\n\n')
          return
        }
        skip.add(account.row.id)
        const reservation = await reserveNeurons(c.env, userId, account.row.id, model, reserve, AI_DAILY_NEURON_LIMIT)
        if (!reservation.ok) {
          if (reservation.reason === 'exhausted') await setExhausted(c.env, userId, account.row.id, 'ai_neurons')
          account = await chooseAiAccount(c.env, userId, accountId, skip)
          continue
        }
        held = reserve
        heldAccount = account
        const candidate = await postJson(
          account,
          accountPath(account, '/ai/v1/chat/completions'),
          upstreamBody,
          STREAM_TIMEOUT_MS,
          upstreamController.signal,
          await gatewayHeadersForAccount(c.env, userId, account.row.id),
        )
        if (candidate.ok) {
          response = candidate
          usedAccount = account
          break
        }
        const failureBody = await candidate.text()
        await settleNeurons(c.env, userId, account.row.id, model, reserve, 0, AI_DAILY_NEURON_LIMIT)
        held = 0
        heldAccount = null
        if (!isNeuronLimitError(failureBody)) {
          status = 'error'
          await sendEvent({
            error: {
              message: extractCfError(failureBody),
              type: 'upstream_error',
              code: 'cloudflare_upstream',
            },
          })
          await write('data: [DONE]\n\n')
          return
        }
        await setExhausted(c.env, userId, account.row.id, 'ai_neurons')
        account = await chooseAiAccount(c.env, userId, accountId, skip)
      }

      const responseBody = response.body
      if (!responseBody) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare returned an empty stream')
      const reader = responseBody.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let firstChunk = true
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (readerGone) {
          await reader.cancel().catch(() => undefined)
          break
        }
        if (firstChunk) {
          stopHeartbeat()
          firstChunk = false
        }
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const inspected = inspectSseLine(line)
          if (inspected.done) seenDone = true
          if (inspected.error) status = 'error'
          if (inspected.usage) usage = inspected.usage
        }
        if (!(await write(value))) {
          await reader.cancel().catch(() => undefined)
          break
        }
      }
      buffer += decoder.decode()
      if (buffer.trim()) {
        const inspected = inspectSseLine(buffer)
        if (inspected.done) seenDone = true
        if (inspected.error) status = 'error'
        if (inspected.usage) usage = inspected.usage
      }
      if (!readerGone && !seenDone) await write('data: [DONE]\n\n')
    } catch (error) {
      status = 'error'
      if (!readerGone) {
        await sendEvent({
          error: {
            message: error instanceof ApiError ? error.message : 'The completion stream failed',
            type: 'server_error',
            code: error instanceof ApiError ? error.code : 'internal',
          },
        })
        await write('data: [DONE]\n\n')
      }
    } finally {
      stopHeartbeat()
      c.req.raw.signal.removeEventListener('abort', onClientAbort)
      if (readerGone) status = 'error'
      if (heldAccount && held > 0) {
        try {
          const actual = usage && usedAccount && heldAccount.row.id === usedAccount.row.id
            ? neuronsForChat(model, usage)
            : 0
          await settleNeurons(c.env, userId, heldAccount.row.id, model, held, actual, AI_DAILY_NEURON_LIMIT)
        } catch (error) {
          console.error(`[inkstone] AI stream reservation release failed (${rid}):`, (error as Error)?.message)
        }
      }
      if (usedAccount) {
        // Accounting happens after the readable content; a failure here must not leave the stream open.
        try {
          if (usage) {
            const neurons = neuronsForChat(model, usage)
            await incrementQuota(c.env, userId, usedAccount.row.id, 'ai_neurons', neurons)
            await createAuditLog(
              c.env,
              userId,
              usedAccount.row.id,
              'ai_chat_completion',
              model,
              chatAuditDetail(rid, 'stream', usage, neurons),
              status,
            )
          } else {
            await createAuditLog(
              c.env,
              userId,
              usedAccount.row.id,
              'ai_chat_completion',
              model,
              `[${rid}] stream ${status} tokens: none (no usage in SSE)`,
              status,
            )
          }
        } catch (error) {
          console.error(`[inkstone] AI stream accounting failed (${rid}):`, (error as Error)?.message)
        }
      }
      await close()
    }
  }

  c.executionCtx.waitUntil(run())

  return new Response(readable, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
    },
  })
})
