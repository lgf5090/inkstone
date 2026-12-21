/** OpenAI-compatible request building, one-shot call and SSE stream adapter. */
import { openAiReasoningFields } from '@shared/reasoning'
import { NO_REDIRECT } from '../lib/no-redirect'
import { readBoundedBytes } from '../lib/body-stream'
import { ONCE_BODY_MAX_BYTES, dialectOf, jsonHeaders, numberOr, onceSignal, parseArgs, parseFrame, postStream, readSse, vettedUrl } from './upstream-shared'
import { sourcesFromOpenAi } from './upstream-sources'
import { stopReasonFor } from './upstream-types'
import type { OnceAnswer } from './upstream-shared'
import type { ModelTurn, UpstreamEvent, UpstreamRequest } from './upstream-types'
export async function fetchOpenAiOnce(request: UpstreamRequest): Promise<OnceAnswer> {
  const guard = onceSignal(request)
  try {
    const url = vettedUrl(openAiEndpoint(request.baseUrl))
    const body: Record<string, unknown> = { ...openAiBody(request), stream: false }
    delete body.stream_options
    const response = await fetch(url, {
      method: 'POST',
      headers: jsonHeaders(request.apiKey),
      body: JSON.stringify(body),
      signal: guard.signal,
      redirect: NO_REDIRECT,
    })
    if (!response.ok) throw new Error(`The provider answered ${response.status}.`)
    const bytes = await readBoundedBytes(response.body, {
      maxBytes: ONCE_BODY_MAX_BYTES,
      tooLarge: () => new Error('The provider returned an oversized response.'),
    })
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] as Record<string, unknown> | undefined : undefined
    const message = choice?.message as Record<string, unknown> | undefined
    const text = typeof message?.content === 'string' ? message.content : ''
    const usage = parsed.usage as Record<string, unknown> | undefined
    const details = usage?.prompt_tokens_details as Record<string, unknown> | undefined
    const cached = numberOr(details?.cached_tokens)
    return {
      text,
      inputTokens: numberOr(usage?.prompt_tokens) ?? 0,
      outputTokens: numberOr(usage?.completion_tokens) ?? 0,
      ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    }
  } finally {
    guard.clear()
  }
}

export function openAiBody(request: UpstreamRequest): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [{ role: 'system', content: request.system }]
  for (const turn of request.turns) {
    if (turn.role === 'user') {
      messages.push({ role: 'user', content: openAiUserContent(turn) })
      continue
    }
    const calls = turn.calls ?? []
    if (!calls.length) {
      messages.push({ role: 'assistant', content: turn.content })
      continue
    }
    messages.push({
      role: 'assistant',
      content: turn.content || null,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
      })),
    })
    for (const call of calls) {
      messages.push({ role: 'tool', tool_call_id: call.id, content: call.result })
    }
  }
  return {
    model: request.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(request.temperature === null ? {} : { temperature: request.temperature }),
    ...(request.topP == null ? {} : { top_p: request.topP }),
    max_tokens: request.maxOutputTokens,
    // The JSON mode every OpenAI-compatible server is expected to read, rather than the schema-carrying
    // form only the newest ones do: a field a relay refuses is worse than one it ignores.
    ...(request.structured ? { response_format: { type: 'json_object' } } : {}),
    ...openAiReasoningFields(dialectOf('openai', request), request.reasoning),
    ...request.extraBody,
    ...(request.tools.length
      ? {
          tools: request.tools.map((tool) => ({
            type: 'function',
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
          })),
        }
      : {}),
  }
}

/**
 * A user turn with a picture or a recording is a part list; one without is the plain string every server
 * accepts.
 *
 * `input_audio` is the field the OpenAI shape was built for and the one its imitators copy — DeepSeek and
 * friends refuse it as an unknown type, which is why a recording only reaches here when the reader ticked
 * audio for the model and `attachments.ts` read the bytes for that same model.
 */
export function openAiUserContent(turn: ModelTurn): unknown {
  const images = turn.images ?? []
  const audio = turn.audio ?? []
  if (!images.length && !audio.length) return turn.content
  return [
    { type: 'text', text: turn.content },
    ...images.map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } })),
    ...audio.map((entry) => ({ type: 'input_audio', input_audio: { data: entry.base64, format: entry.format } })),
  ]
}

export async function* streamOpenAi(request: UpstreamRequest): AsyncGenerator<UpstreamEvent> {
  const url = vettedUrl(openAiEndpoint(request.baseUrl))
  const response = await postStream({
    url: url.toString(),
    init: {
      method: 'POST',
      headers: jsonHeaders(request.apiKey),
      body: JSON.stringify(openAiBody(request)),
      redirect: NO_REDIRECT,
    },
  }, request.signal)

  const pending = new Map<number, { id: string, name: string, args: string }>()
  for await (const data of readSse(response.body!, request.signal)) {
    const parsed = parseFrame(data)
    if (!parsed) continue
    const usage = parsed.usage as Record<string, unknown> | undefined
    if (usage) {
      const details = usage.prompt_tokens_details as Record<string, unknown> | undefined
      yield {
        type: 'usage',
        inputTokens: numberOr(usage.prompt_tokens) ?? 0,
        outputTokens: numberOr(usage.completion_tokens) ?? 0,
        ...(numberOr(details?.cached_tokens) !== undefined ? { cachedInputTokens: numberOr(details?.cached_tokens) } : {}),
      }
    }
    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined
    if (!choice) continue
    const delta = (choice.delta ?? {}) as Record<string, unknown>
    if (typeof delta.content === 'string' && delta.content) yield { type: 'text', delta: delta.content }
    // DeepSeek-R1 and friends stream their chain of thought on a separate field.
    if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
      yield { type: 'reasoning', delta: delta.reasoning_content as string }
    }
    // A searched answer arrives with its citations as annotations on the text, one frame per delta.
    const annotations = sourcesFromOpenAi(delta.annotations)
    if (annotations.length) yield { type: 'sources', sources: annotations }
    const calls = Array.isArray(delta.tool_calls) ? (delta.tool_calls as Record<string, unknown>[]) : []
    for (const call of calls) {
      const slot = numberOr(call.index) ?? 0
      const fn = (call.function ?? {}) as Record<string, unknown>
      const entry = pending.get(slot) ?? { id: '', name: '', args: '' }
      if (typeof call.id === 'string') entry.id = call.id
      if (typeof fn.name === 'string') entry.name += fn.name
      if (typeof fn.arguments === 'string') entry.args += fn.arguments
      pending.set(slot, entry)
    }
    if (typeof choice.finish_reason === 'string' && choice.finish_reason !== 'tool_calls') {
      for (const entry of flush(pending)) yield entry
      // `length` is the cap: the answer stops mid-sentence, and a turn filed as finished would leave
      // the reader guessing whether the model was done or simply out of room.
      if (choice.finish_reason === 'length') yield { type: 'truncated' }
      const blocked = stopReasonFor(choice.finish_reason)
      if (blocked) yield { type: 'stop-reason', reason: blocked }
    }
  }
  for (const entry of flush(pending)) yield entry
}

export function flush(pending: Map<number, { id: string, name: string, args: string }>): UpstreamEvent[] {
  const out: UpstreamEvent[] = []
  for (const [slot, entry] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
    if (!entry.name) continue
    out.push({ type: 'tool-call', id: entry.id || `${entry.name}-${slot}`, name: entry.name, args: parseArgs(entry.args) })
    pending.delete(slot)
  }
  return out
}

export function openAiEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (base.endsWith('/chat/completions')) return base
  // A reader pastes a host, not a path ("https://api.openai.com"), and the OpenAI-compatible
  // services answer under /v1; a base that already carries a path is left exactly as written.
  const afterHost = base.replace(/^[a-z]+:\/\//i, '')
  return afterHost.includes('/') ? `${base}/chat/completions` : `${base}/v1/chat/completions`
}

