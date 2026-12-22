import { MAX_ATTEMPTS, OpenAiError, classifyUpstream, corsHeaders, upstreamMessage } from './gateway-protocol-http'
import { acquireAccount, fallbackUsage, finalize, readUsage, type Acquired, type Usage } from './gateway-protocol-upstream'
/** Gateway protocol streaming proxy, SSE parsing, and embedding requests. */
/** Shared OpenAI-compatible gateway error, auth, upstream call, and streaming protocol conversion helpers. */
import { type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { cfFetchRaw } from '../cloudflare/cf-api'

import { type CanonicalRequest } from '../cloudflare/ai-gateway-models'
import { type GatewayKeyAuth } from '../cloudflare/ai-gateway-keys'
import { markAccountFailure, setAccountStatus } from '../cloudflare/ai-gateway-quota'
import { type GatewayRequestInput } from '../cloudflare/ai-gateway-log'
import { gatewayHeadersForAccount } from '../cloudflare/ai-gateway-routing'

import { storeGatewayResponse } from '../cloudflare/ai-gateway-responses'

export function streamHeaders(c: Context<AppBindings>, requestId: string): Record<string, string> {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-request-id': requestId,
    ...corsHeaders(c),
  }
}

export async function proxyChatStream(
  c: Context<AppBindings>,
  response: Response,
  acquired: Acquired,
  request: CanonicalRequest,
  key: GatewayKeyAuth,
  started: number,
  requestId: string,
): Promise<Response> {
  const body = response.body
  if (!body) throw new OpenAiError(502, 'Cloudflare returned an empty stream', 'api_error', 'upstream_error')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const abort = new AbortController()
  const onAbort = (): void => { abort.abort() }
  c.req.raw.signal?.addEventListener('abort', onAbort)
  let buffer = ''
  let usage: Usage | null = null
  let text = ''
  let status: GatewayRequestInput['status'] = 'success'
  let errorCode: string | null = null
  let meta = { id: '', created: 0 }
  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (payload: Record<string, unknown>): void => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
      }
      const handleLine = (line: string): void => {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) {
          if (trimmed) controller.enqueue(encoder.encode(`${line}\n`))
          return
        }
        const payload = trimmed.slice(5).trim()
        if (payload === '[DONE]') return
        let parsed: Record<string, unknown>
        try {
          const value = JSON.parse(payload) as unknown
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
          parsed = value as Record<string, unknown>
        } catch {
          controller.enqueue(encoder.encode(`${line}\n`))
          return
        }
        if (parsed.error) {
          status = 'error'
          errorCode = 'upstream_stream_error'
          sendEvent(parsed)
          return
        }
        if (typeof parsed.id === 'string' && parsed.id) meta = { ...meta, id: parsed.id }
        if (typeof parsed.created === 'number') meta = { ...meta, created: parsed.created }
        const nextUsage = readUsage(parsed.usage)
        if (nextUsage) usage = nextUsage
        const choices = Array.isArray(parsed.choices) ? parsed.choices : []
        const choice = choices[0] as Record<string, unknown> | undefined
        const delta = choice && typeof choice === 'object' ? choice.delta as Record<string, unknown> | undefined : undefined
        if (delta && typeof delta.content === 'string') text += delta.content
        const payloadOnly: Record<string, unknown> = { ...parsed, model: request.alias }
        delete payloadOnly.usage
        sendEvent(payloadOnly)
      }
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) handleLine(line)
        }
        buffer += decoder.decode()
        if (buffer.trim()) handleLine(buffer)
        if (request.includesUsage && usage) {
          sendEvent({
            id: meta.id || `chatcmpl-${requestId}`,
            object: 'chat.completion.chunk',
            created: meta.created || Math.floor(Date.now() / 1000),
            model: request.alias,
            choices: [],
            usage: {
              prompt_tokens: usage.prompt,
              completion_tokens: usage.completion,
              total_tokens: usage.total,
              ...(usage.neurons !== undefined ? { neurons: usage.neurons } : {}),
            },
          })
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      } catch {
        status = 'client_abort'
      } finally {
        c.req.raw.signal?.removeEventListener('abort', onAbort)
        try {
          await finalize(c.env, key, {
            request,
            acquired,
            at: Date.now(),
            started,
            usage: usage ?? fallbackUsage(request, text),
            status,
            httpStatus: 200,
            errorCode,
            requestId,
          })
        } catch (error) {
          console.error('[inkstone] gateway stream accounting failed:', (error as Error)?.message)
        }
        controller.close()
      }
    },
    cancel() {
      void reader.cancel().catch(() => undefined)
    },
  })
  return new Response(stream, { headers: streamHeaders(c, requestId) })
}

export function parseSseData(line: string): { delta?: string; usage?: Usage; error?: boolean } | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return null
  const payload = trimmed.slice(5).trim()
  if (payload === '[DONE]') return null
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    if (parsed.error) return { error: true }
    const usage = readUsage(parsed.usage)
    const choices = Array.isArray(parsed.choices) ? parsed.choices : []
    const choice = choices[0] as Record<string, unknown> | undefined
    const delta = choice && typeof choice === 'object' ? choice.delta as Record<string, unknown> | undefined : undefined
    return {
      ...(usage ? { usage } : {}),
      ...(delta && typeof delta.content === 'string' ? { delta: delta.content } : {}),
    }
  } catch {
    return null
  }
}

export async function proxyResponsesStream(
  c: Context<AppBindings>,
  response: Response,
  acquired: Acquired,
  request: CanonicalRequest,
  key: GatewayKeyAuth,
  started: number,
  requestId: string,
): Promise<Response> {
  const body = response.body
  if (!body) throw new OpenAiError(502, 'Cloudflare returned an empty stream', 'api_error', 'upstream_error')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const responseId = `resp_${requestId}`
  const itemId = `msg_${requestId}`
  const createdAt = Math.floor(Date.now() / 1000)
  let buffer = ''
  let text = ''
  let usage: Usage | null = null
  let status: GatewayRequestInput['status'] = 'success'
  let sequence = 0
  let textStarted = false
  const toolItems = new Map<number, { id: string; name: string; arguments: string }>()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (type: string, data: Record<string, unknown>): void => {
        controller.enqueue(new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`))
      }
      const responseObject = (state: string, output: unknown[] = []): Record<string, unknown> => ({
        id: responseId,
        object: 'response',
        created_at: createdAt,
        status: state,
        model: request.alias,
        store: request.store,
        previous_response_id: request.previousResponseId ?? null,
        output,
        usage: usage
          ? {
              input_tokens: usage.prompt,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: usage.completion,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: usage.total,
            }
          : null,
      })
      send('response.created', { response: responseObject('in_progress') })
      send('response.in_progress', { response: responseObject('in_progress') })
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            const parsed = parseSseData(line)
            if (!parsed) continue
            if (parsed.usage) usage = parsed.usage
            if (parsed.error) { status = 'error' }
            if (parsed.delta) {
              if (!textStarted) {
                textStarted = true
                send('response.output_item.added', {
                  output_index: 0,
                  item: { type: 'message', id: itemId, status: 'in_progress', role: 'assistant', content: [] },
                })
                send('response.content_part.added', {
                  item_id: itemId, output_index: 0, content_index: 0,
                  part: { type: 'output_text', text: '', annotations: [] },
                })
              }
              text += parsed.delta
              send('response.output_text.delta', {
                item_id: itemId, output_index: 0, content_index: 0, delta: parsed.delta,
              })
            }
            const calls = extractToolDeltas(line)
            for (const call of calls) {
              const current = toolItems.get(call.index) ?? { id: `call_${requestId}_${call.index}`, name: '', arguments: '' }
              if (call.name) current.name = call.name
              current.arguments += call.arguments
              toolItems.set(call.index, current)
              if (call.name) {
                send('response.output_item.added', {
                  output_index: textStarted ? 1 + call.index : call.index,
                  item: { type: 'function_call', id: current.id, call_id: current.id, name: current.name, arguments: '', status: 'in_progress' },
                })
              }
              if (call.arguments) {
                send('response.function_call_arguments.delta', {
                  item_id: current.id, output_index: textStarted ? 1 + call.index : call.index, delta: call.arguments,
                })
              }
            }
          }
        }
        buffer += decoder.decode()
        if (buffer.trim()) {
          const parsed = parseSseData(buffer)
          if (parsed?.usage) usage = parsed.usage
          if (parsed?.delta) text += parsed.delta
        }
        if (status === 'error') {
          send('response.failed', {
            response: {
              ...responseObject('failed', []),
              error: { code: 'upstream_stream_error', message: 'The upstream stream reported an error' },
            },
          })
        } else {
          if (textStarted) {
            send('response.output_text.done', {
              item_id: itemId, output_index: 0, content_index: 0, text,
            })
            send('response.content_part.done', {
              item_id: itemId, output_index: 0, content_index: 0,
              part: { type: 'output_text', text, annotations: [] },
            })
            send('response.output_item.done', {
              output_index: 0,
              item: { type: 'message', id: itemId, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] },
            })
          }
          for (const [index, call] of toolItems) {
            send('response.function_call_arguments.done', {
              item_id: call.id, output_index: textStarted ? 1 + index : index, arguments: call.arguments,
            })
            send('response.output_item.done', {
              output_index: textStarted ? 1 + index : index,
              item: { type: 'function_call', id: call.id, call_id: call.id, name: call.name, arguments: call.arguments, status: 'completed' },
            })
          }
          const finalUsage = usage ?? fallbackUsage(request, text)
          const output = streamOutput(text, toolItems, itemId, requestId)
          let stored = request.store
          if (request.store) {
            const result = await storeGatewayResponse(c.env, {
              id: responseId,
              userId: key.userId,
              keyId: key.id,
              model: request.alias,
              previousResponseId: request.previousResponseId ?? null,
              instructions: request.instructions ?? null,
              canonicalMessages: request.messages,
              outputItems: output as Record<string, unknown>[],
              outputText: text,
              usage: { input_tokens: finalUsage.prompt, output_tokens: finalUsage.completion, total_tokens: finalUsage.total },
              metadata: request.metadata ?? null,
            })
            stored = result.stored
          }
          send('response.completed', {
            response: {
              ...responseObject('completed', output),
              store: stored,
              usage: {
                input_tokens: finalUsage.prompt,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: finalUsage.completion,
                output_tokens_details: { reasoning_tokens: 0 },
                total_tokens: finalUsage.total,
              },
            },
          })
        }
      } catch {
        status = 'client_abort'
      } finally {
        try {
          await finalize(c.env, key, {
            request,
            acquired,
            at: Date.now(),
            started,
            usage: usage ?? fallbackUsage(request, text),
            status,
            httpStatus: 200,
            errorCode: status === 'error' ? 'upstream_stream_error' : null,
            requestId,
          })
        } catch (error) {
          console.error('[inkstone] gateway responses accounting failed:', (error as Error)?.message)
        }
        controller.close()
      }
    },
    cancel() {
      void reader.cancel().catch(() => undefined)
    },
  })
  return new Response(stream, { headers: streamHeaders(c, requestId) })
}

export function extractToolDeltas(line: string): Array<{ index: number; name?: string; arguments: string }> {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) return []
  try {
    const parsed = JSON.parse(trimmed.slice(5).trim()) as Record<string, unknown>
    const choices = Array.isArray(parsed.choices) ? parsed.choices : []
    const delta = choices[0] && typeof choices[0] === 'object'
      ? (choices[0] as Record<string, unknown>).delta as Record<string, unknown> | undefined
      : undefined
    const calls = delta && Array.isArray(delta.tool_calls) ? delta.tool_calls : []
    return calls.map((call, fallback) => {
      const record = call as Record<string, unknown>
      const fn = record.function as Record<string, unknown> | undefined
      return {
        index: typeof record.index === 'number' ? record.index : fallback,
        ...(fn && typeof fn.name === 'string' && fn.name ? { name: fn.name } : {}),
        arguments: fn && typeof fn.arguments === 'string' ? fn.arguments : '',
      }
    })
  } catch {
    return []
  }
}

export function streamOutput(
  text: string,
  tools: Map<number, { id: string; name: string; arguments: string }>,
  itemId: string,
  requestId: string,
): Record<string, unknown>[] {
  const output: Record<string, unknown>[] = []
  if (text) {
    output.push({
      type: 'message', id: itemId, status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }],
    })
  }
  for (const [index, call] of tools) {
    output.push({
      type: 'function_call',
      id: call.id || `call_${requestId}_${index}`,
      call_id: call.id || `call_${requestId}_${index}`,
      name: call.name,
      arguments: call.arguments,
      status: 'completed',
    })
  }
  if (output.length === 0) {
    output.push({ type: 'message', id: itemId, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: '', annotations: [] }] })
  }
  return output
}

export async function callEmbeddingUpstream(
  c: Context<AppBindings>,
  alias: string,
  workerModel: string,
  input: string | string[],
  reserve: number,
  limit: number,
  skip: Set<string>,
  userId: string,
): Promise<{ response: Response; acquired: Acquired } | { failure: 'no_account' | 'upstream'; upstreamStatus?: number; message?: string }> {
  let lastStatus: number | undefined
  let lastMessage = 'All eligible accounts failed'
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const acquired = await acquireAccount(c.env, userId, alias, reserve, limit, skip)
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
      response = await cfFetchRaw(acquired.account.auth, `/accounts/${encodeURIComponent(cfId)}/ai/v1/embeddings`, {
        method: 'POST',
        body: { model: workerModel, input, encoding_format: 'float' },
        timeoutMs: 120_000,
        headers: { Accept: 'application/json', ...routingHeaders },
      })
    } catch (error) {
      if (error instanceof ApiError && error.code === 'cloudflare_not_configured') {
        await markAccountFailure(c.env, userId, acquired.account.row.id, 'auth_error', 'missing_credentials')
      } else {
        lastStatus = 502
        lastMessage = (error as Error)?.message ?? 'The upstream embedding request failed'
        await markAccountFailure(c.env, userId, acquired.account.row.id, 'cooling', 'upstream_timeout')
      }
      skip.add(acquired.account.row.id)
      continue
    }
    if (response.ok) return { response, acquired }
    lastStatus = response.status
    const raw = await response.text()
    lastMessage = upstreamMessage(raw)
    const kind = classifyUpstream(response.status, raw)
    if (kind === 'client') return { failure: 'upstream', upstreamStatus: response.status, message: lastMessage }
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
