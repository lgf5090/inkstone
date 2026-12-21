/** Gemini request building, schema conversion, one-shot call and stream adapter. */
import { pickRelayHeaders } from '@shared/ai-proxy-guard'
import { geminiThinkingConfig } from '@shared/reasoning'
import { NO_REDIRECT } from '../lib/no-redirect'
import { readBoundedBytes } from '../lib/body-stream'
import { ONCE_BODY_MAX_BYTES, dialectOf, numberOr, onceSignal, parseFrame, postStream, readSse, vettedUrl } from './upstream-shared'
import { sourcesFromGemini } from './upstream-sources'
import { UpstreamError, stopReasonFor } from './upstream-types'
import type { OnceAnswer } from './upstream-shared'
import type { UpstreamEvent, UpstreamRequest } from './upstream-types'
export async function fetchGeminiOnce(request: UpstreamRequest): Promise<OnceAnswer> {
  const guard = onceSignal(request)
  try {
    const url = vettedUrl(geminiGenerateEndpoint(request.baseUrl, request.model))
    const response = await fetch(url, {
      method: 'POST',
      headers: geminiHeaders(request.apiKey),
      body: JSON.stringify(geminiBody(request)),
      signal: guard.signal,
      redirect: NO_REDIRECT,
    })
    if (!response.ok) throw new Error(`The provider answered ${response.status}.`)
    const bytes = await readBoundedBytes(response.body, {
      maxBytes: ONCE_BODY_MAX_BYTES,
      tooLarge: () => new Error('The provider returned an oversized response.'),
    })
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
    const candidate = Array.isArray(parsed.candidates) ? parsed.candidates[0] as Record<string, unknown> | undefined : undefined
    const parts = ((candidate?.content as Record<string, unknown> | undefined)?.parts ?? []) as Record<string, unknown>[]
    // A thought part is not the answer, exactly as in the streamed shape.
    const text = parts
      .filter((part) => typeof part.text === 'string' && part.thought !== true)
      .map((part) => part.text as string)
      .join('')
    const usage = (parsed.usageMetadata ?? parsed.usage_metadata) as Record<string, unknown> | undefined
    const cached = numberOr(usage?.cachedContentTokenCount ?? usage?.cached_content_token_count)
    return {
      text,
      inputTokens: numberOr(usage?.promptTokenCount ?? usage?.prompt_tokens) ?? 0,
      outputTokens: numberOr(usage?.candidatesTokenCount ?? usage?.candidates_tokens) ?? 0,
      ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    }
  } finally {
    guard.clear()
  }
}

// ------------------------------------------------------------------- Gemini

export function geminiBody(request: UpstreamRequest): Record<string, unknown> {
  const contents: Record<string, unknown>[] = []
  for (const turn of request.turns) {
    const parts: Record<string, unknown>[] = []
    if (turn.content) parts.push({ text: turn.content })
    for (const image of turn.images ?? []) {
      parts.push({ inlineData: { mimeType: image.mime, data: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1) } })
    }
    for (const call of turn.calls ?? []) {
      // The signature belongs to the call itself: Google answers a follow-up function response with a 400
      // when the model's own call is echoed without it, so it travels beside the name and args.
      parts.push({
        functionCall: { name: call.name, args: (call.args as Record<string, unknown>) ?? {} },
        ...(call.signature ? { thoughtSignature: call.signature } : {}),
      })
    }
    for (const call of turn.calls ?? []) {
      parts.push({ functionResponse: { name: call.name, response: { result: call.result } } })
    }
    if (!parts.length) parts.push({ text: ' ' })
    contents.push({ role: turn.role === 'assistant' ? 'model' : 'user', parts })
  }
  return {
    systemInstruction: { parts: [{ text: request.system }] },
    contents,
    generationConfig: {
      ...(request.temperature === null ? {} : { temperature: request.temperature }),
      ...(request.topP == null ? {} : { topP: request.topP }),
      maxOutputTokens: request.maxOutputTokens,
      ...(request.structured ? { responseMimeType: 'application/json' } : {}),
      ...geminiThinkingConfig(dialectOf('gemini', request), request.reasoning, request.model),
    },
    // One `tools` array: Google's grounding entry is a sibling of the function declarations, and a
    // second `tools` key in this object would silently drop whichever came first.
    ...(request.tools.length || request.webSearch
      ? {
          tools: [
            ...(request.webSearch ? [{ googleSearch: {} }] : []),
            ...(request.tools.length
              ? [{
                  functionDeclarations: request.tools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    // Gemini refuses the whole request on a schema keyword it does not know, so the
                    // provider's dialect is applied here rather than to every provider's payload.
                    parameters: geminiSchema(tool.parameters),
                  })),
                }]
              : []),
          ],
        }
      : {}),
  }
}

/**
 * The subset of JSON Schema Gemini's function declarations accept.
 *
 * `additionalProperties` is the one the app's own generator emits on every object and string; Google
 * answers it with a 400 for the whole turn. Keys are dropped rather than rewritten, and the recursion
 * reaches nested objects and array items because a tool may describe either.
 */
export const GEMINI_SCHEMA_KEYS = new Set([
  'type', 'description', 'enum', 'format', 'nullable', 'items', 'properties', 'required', 'anyOf',
  'minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength', 'pattern', 'title',
  'propertyOrdering',
])

export function geminiSchema(schema: unknown): Record<string, unknown> | undefined {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return undefined
  const source = schema as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue
    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const properties: Record<string, unknown> = {}
      for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
        const sanitized = geminiSchema(child)
        if (sanitized) properties[name] = sanitized
      }
      if (Object.keys(properties).length) out.properties = properties
      continue
    }
    if (key === 'items') {
      const sanitized = geminiSchema(value)
      if (sanitized) out.items = sanitized
      continue
    }
    if (key === 'anyOf' && Array.isArray(value)) {
      const branches = value.map(geminiSchema).filter((entry): entry is Record<string, unknown> => Boolean(entry))
      if (branches.length) out.anyOf = branches
      continue
    }
    out[key] = value
  }
  return out
}

export async function* streamGemini(request: UpstreamRequest): AsyncGenerator<UpstreamEvent> {
  const url = vettedUrl(geminiEndpoint(request.baseUrl, request.model))
  const response = await postStream({
    url: url.toString(),
    init: {
      method: 'POST',
      headers: geminiHeaders(request.apiKey),
      body: JSON.stringify(geminiBody(request)),
      redirect: NO_REDIRECT,
    },
  }, request.signal)

  let callIndex = 0
  for await (const data of readSse(response.body!, request.signal)) {
    const parsed = parseFrame(data)
    if (!parsed) continue
    const usage = (parsed.usageMetadata ?? parsed.usage_metadata) as Record<string, unknown> | undefined
    if (usage) {
      const cached = numberOr(usage.cachedContentTokenCount ?? usage.cached_content_token_count)
      yield {
        type: 'usage',
        inputTokens: numberOr(usage.promptTokenCount ?? usage.prompt_tokens) ?? 0,
        outputTokens: numberOr(usage.candidatesTokenCount ?? usage.candidates_tokens) ?? 0,
        ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
      }
    }
    const candidate = Array.isArray(parsed.candidates) ? (parsed.candidates[0] as Record<string, unknown>) : undefined
    const parts = ((candidate?.content as Record<string, unknown> | undefined)?.parts ?? []) as Record<string, unknown>[]
    for (const part of parts) {
      if (typeof part.text === 'string' && part.text) {
        yield part.thought === true ? { type: 'reasoning', delta: part.text } : { type: 'text', delta: part.text }
      }
      const call = part.functionCall as Record<string, unknown> | undefined
      if (call && typeof call.name === 'string') {
        callIndex++
        yield {
          type: 'tool-call',
          id: `${call.name}-${callIndex}`,
          name: call.name,
          args: (call.args as Record<string, unknown>) ?? {},
          ...(typeof part.thoughtSignature === 'string' ? { signature: part.thoughtSignature } : {}),
        }
      }
    }
    // Gemini hangs the pages it grounded on off the candidate rather than the text, and repeats the
    // whole list as the answer streams, so the runner de-duplicates by url rather than here.
    const grounded = sourcesFromGemini(candidate?.groundingMetadata)
    if (grounded.length) yield { type: 'sources', sources: grounded }
    // Gemini names the reason on the last candidate, which often carries no parts at all.
    if (candidate?.finishReason === 'MAX_TOKENS') yield { type: 'truncated' }
    const blocked = stopReasonFor(candidate?.finishReason)
    if (blocked) yield { type: 'stop-reason', reason: blocked }
  }
}

/**
 * Gemini puts the model in the path and takes the key from a header rather than the query, so the address
 * is assembled rather than configured. `alt=sse` is what makes the response a stream of frames instead of
 * one JSON array.
 */
export function geminiEndpoint(baseUrl: string, model: string): string {  return geminiModelEndpoint(baseUrl, model, 'streamGenerateContent?alt=sse')
}

/** The non-streaming sibling of {@link geminiEndpoint}, for the recovery path. */
export function geminiGenerateEndpoint(baseUrl: string, model: string): string {
  return geminiModelEndpoint(baseUrl, model, 'generateContent')
}

export function geminiModelEndpoint(baseUrl: string, model: string, action: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  const trimmed = base.replace(/\/v1beta$/, '').replace(/\/models$/, '')
  return `${trimmed}/v1beta/models/${encodeURIComponent(model)}:${action}`
}

/**
 * Gemini's key rides in its own header rather than as a bearer token.
 *
 * An API key sent as `Authorization: Bearer` is read as an OAuth token and refused with 401, which is what
 * every request to this wire did before this header existed. The gateway header list already carries the
 * name, so the guard's allowlist is unchanged.
 */
export function geminiHeaders(apiKey: string): Record<string, string> {
  const merged = pickRelayHeaders({
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-goog-api-key': apiKey,
  }) as Record<string, string>
  if (!merged['x-goog-api-key']) throw new UpstreamError('auth', 'This provider needs an API key before it can be used.')
  return merged
}

// -------------------------------------------------------------------- shared

