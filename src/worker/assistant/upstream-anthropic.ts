/** Anthropic request building, prompt caching, one-shot call and SSE stream adapter. */
import { pickRelayHeaders } from '@shared/ai-proxy-guard'
import { estimateTokens } from '@shared/assistant'
import { anthropicReasoning } from '@shared/reasoning'
import { NO_REDIRECT } from '../lib/no-redirect'
import { readBoundedBytes } from '../lib/body-stream'
import { ONCE_BODY_MAX_BYTES, dialectOf, numberOr, onceSignal, parseArgs, parseFrame, postStream, readSse, vettedUrl } from './upstream-shared'
import { sourcesFromAnthropicBlock, sourcesFromAnthropicCitations } from './upstream-sources'
import { UpstreamError, stopReasonFor } from './upstream-types'
import type { OnceAnswer } from './upstream-shared'
import type { UpstreamEvent, UpstreamRequest } from './upstream-types'
export async function fetchAnthropicOnce(request: UpstreamRequest): Promise<OnceAnswer> {
  const guard = onceSignal(request)
  try {
    const url = vettedUrl(anthropicEndpoint(request.baseUrl))
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...anthropicHeaders(request.apiKey), accept: 'application/json' },
      body: JSON.stringify(anthropicBody(request, false)),
      signal: guard.signal,
      redirect: NO_REDIRECT,
    })
    if (!response.ok) throw new Error(`The provider answered ${response.status}.`)
    const bytes = await readBoundedBytes(response.body, {
      maxBytes: ONCE_BODY_MAX_BYTES,
      tooLarge: () => new Error('The provider returned an oversized response.'),
    })
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
    const blocks = Array.isArray(parsed.content) ? parsed.content as Record<string, unknown>[] : []
    const text = blocks
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('')
    const usage = (parsed.usage ?? {}) as Record<string, unknown>
    const cached = numberOr(usage.cache_read_input_tokens)
    return {
      text,
      inputTokens: numberOr(usage.input_tokens) ?? 0,
      outputTokens: numberOr(usage.output_tokens) ?? 0,
      ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    }
  } finally {
    guard.clear()
  }
}

// ---------------------------------------------------------------- Anthropic

/**
 * The shortest prefix Anthropic keeps at all.
 *
 * A breakpoint is bought, not free: the vendor charges a write premium on the prefix it marks and only
 * answers cheaply on the turns that find it. Below its own floor nothing is ever found, so the honest
 * request is the one that asks for nothing. This is the floor published for the Sonnet and Opus models;
 * Haiku's is higher, and a prefix between the two is written and then not kept — one wasted premium on
 * the shortest requests, which is why the gate is not tuned per model.
 */
export const ANTHROPIC_MIN_CACHE_PREFIX_TOKENS = 1_024

/** The ephemeral breakpoint Anthropic's docs name, with no ttl: the default lifetime is the one wanted. */
export type AnthropicCacheControl = { type: 'ephemeral' }

/**
 * Where an Anthropic request is worth putting a breakpoint, or null when it is not.
 *
 * Measured on the system prompt and the tool schemas together, because in the vendor's own render order
 * that pair *is* the head of the prompt — and it is the head that repeats: every step of a turn sends the
 * same instructions and the same schemas, and a turn that calls three tools sends them four times over.
 * The conversation is deliberately not marked: it changes with every turn, and a breakpoint that no later
 * request reaches is only the write cost.
 */
export function anthropicCacheBreakpoint(
  system: string,
  tools: readonly Record<string, unknown>[],
): AnthropicCacheControl | null {
  const prefix = estimateTokens(system) + estimateTokens(JSON.stringify(tools))
  return prefix >= ANTHROPIC_MIN_CACHE_PREFIX_TOKENS ? { type: 'ephemeral' } : null
}

export function anthropicBody(request: UpstreamRequest, stream: boolean): Record<string, unknown> {
  const blocks: Record<string, unknown>[] = []
  for (const turn of request.turns) {
    if (turn.role === 'user') {
      blocks.push({
        role: 'user',
        content: turn.images?.length
          ? [
              { type: 'text', text: turn.content },
              ...turn.images.map((image) => ({
                type: 'image',
                source: { type: 'base64', media_type: image.mime, data: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1) },
              })),
            ]
          : turn.content,
      })
      continue
    }
    const calls = turn.calls ?? []
    const content: Record<string, unknown>[] = []
    if (turn.content) content.push({ type: 'text', text: turn.content })
    for (const call of calls) {
      content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args ?? {} })
    }
    if (!content.length) content.push({ type: 'text', text: ' ' })
    blocks.push({ role: 'assistant', content })
    const results = calls.map((call) => ({
      type: 'tool_result',
      tool_use_id: call.id,
      content: call.result,
      ...(call.error ? { is_error: true } : {}),
    }))
    if (results.length) blocks.push({ role: 'user', content: results })
  }
  const thinking = anthropicReasoning(dialectOf('anthropic', request), request.reasoning, request.maxOutputTokens)
  const tools: Record<string, unknown>[] = [
    ...request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    })),
    // The vendor's own search tool. Asking for it by its dated type is what makes the
    // composer's switch real on this protocol instead of a field that gets ignored.
    ...(request.webSearch ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] : []),
  ]
  // Two breakpoints on the one part of the request that never changes: the last schema entry ends the
  // tools block, and the system blocks follow it, so between them they cover the whole cached head.
  const cache = anthropicCacheBreakpoint(request.system, tools)
  if (cache && tools.length) tools[tools.length - 1] = { ...tools[tools.length - 1]!, cache_control: cache }
  // A breakpoint only exists on a block, so a cacheable request sends its instructions as a block list;
  // one empty text block is refused by the vendor, so an empty system stays the string it already is.
  const system = cache && request.system.trim()
    ? [{ type: 'text', text: request.system, cache_control: cache }]
    : request.system
  return {
    model: request.model,
    system,
    messages: blocks,
    max_tokens: request.maxOutputTokens,
    // Whether the reader's sampling settings may travel at all is the model's own rule, not this
    // request's: see `anthropicReasoning` for which models refuse them and why.
    ...(thinking.sampling && request.temperature !== null ? { temperature: request.temperature } : {}),
    ...(thinking.sampling && request.topP != null ? { top_p: request.topP } : {}),
    ...thinking.fields,
    stream,
    // `request.structured` sends nothing here, and that is the answer rather than a guess: this wire
    // has no JSON-mode field to set — the vendor's documented route to a constrained shape is a tool
    // definition, and inventing a `response_format` key here would be a 400 waiting for a reader.
    ...request.extraBody,
    ...(tools.length ? { tools } : {}),
  }
}

export async function* streamAnthropic(request: UpstreamRequest): AsyncGenerator<UpstreamEvent> {
  const url = vettedUrl(anthropicEndpoint(request.baseUrl))
  const response = await postStream({
    url: url.toString(),
    init: {
      method: 'POST',
      headers: anthropicHeaders(request.apiKey),
      body: JSON.stringify(anthropicBody(request, true)),
      redirect: NO_REDIRECT,
    },
  }, request.signal)

  interface OpenBlock { kind: string, id: string, name: string, json: string }
  const open = new Map<number, OpenBlock>()
  // Anthropic reports the prompt size once, at the start, and the answer size at the end; the two
  // arrive in different events and the reader's usage meter needs both.
  let inputTokens = 0
  for await (const data of readSse(response.body!, request.signal)) {
    const parsed = parseFrame(data)
    if (!parsed) continue
    const type = parsed.type
    if (type === 'message_start') {
      const message = (parsed.message ?? {}) as Record<string, unknown>
      const start = (message.usage ?? {}) as Record<string, unknown>
      inputTokens = numberOr(start.input_tokens) ?? 0
    } else if (type === 'content_block_start') {
      const index = numberOr((parsed.index as number | undefined)) ?? 0
      const block = (parsed.content_block ?? {}) as Record<string, unknown>
      // A search is a block of its own, and it arrives whole: the results are in it before the text
      // that leans on them is streamed.
      const searched = sourcesFromAnthropicBlock(block)
      if (searched.length) yield { type: 'sources', sources: searched }
      open.set(index, {
        kind: String(block.type ?? ''),
        id: String(block.id ?? ''),
        name: String(block.name ?? ''),
        json: '',
      })
    } else if (type === 'content_block_delta') {
      const index = numberOr((parsed.index as number | undefined)) ?? 0
      const delta = (parsed.delta ?? {}) as Record<string, unknown>
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        yield { type: 'text', delta: delta.text }
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        yield { type: 'reasoning', delta: delta.thinking }
      } else if (delta.type === 'citations_delta') {
        const cited = sourcesFromAnthropicCitations([delta.citation])
        if (cited.length) yield { type: 'sources', sources: cited }
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const block = open.get(index)
        if (block) block.json += delta.partial_json
      }
    } else if (type === 'content_block_stop') {
      const index = numberOr((parsed.index as number | undefined)) ?? 0
      const block = open.get(index)
      open.delete(index)
      if (block?.kind === 'tool_use') {
        yield { type: 'tool-call', id: block.id || `${block.name}-${index}`, name: block.name, args: parseArgs(block.json) }
      }
    } else if (type === 'message_delta') {
      // Anthropic says why it stopped in the same event that carries the answer's size.
      const stopReason = (parsed.delta as Record<string, unknown> | undefined)?.stop_reason
      if (stopReason === 'max_tokens') yield { type: 'truncated' }
      const blocked = stopReasonFor(stopReason)
      if (blocked) yield { type: 'stop-reason', reason: blocked }
      const usage = (parsed.usage ?? {}) as Record<string, unknown>
      const input = numberOr(usage.input_tokens) ?? inputTokens
      const output = numberOr(usage.output_tokens)
      const cached = numberOr(usage.cache_read_input_tokens)
      if (input > 0 || output !== undefined || cached !== undefined) {
        yield { type: 'usage', inputTokens: input, outputTokens: output ?? 0, ...(cached !== undefined ? { cachedInputTokens: cached } : {}) }
      }
    }
  }
}

export function anthropicEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (base.endsWith('/messages')) return base
  if (base.endsWith('/v1')) return `${base}/messages`
  return `${base}/v1/messages`
}

export function anthropicHeaders(apiKey: string): Record<string, string> {
  const merged = pickRelayHeaders({
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
  }) as Record<string, string>
  if (!merged['x-api-key']) throw new UpstreamError('auth', 'This provider needs an API key before it can be used.')
  return merged
}
