/** Shared upstream timeout, retry, SSE reading, URL and error-description helpers. */
import { assertRelayableEndpoint, pickRelayHeaders } from '@shared/ai-proxy-guard'
import { type AssistantProtocol, type ReasoningDialect } from '@shared/assistant'
import { reasoningDialect } from '@shared/reasoning'
import { isRedirectResponse } from '../lib/no-redirect'
import { readBoundedBytes } from '../lib/body-stream'
import { UpstreamError } from './upstream-types'
import type { UpstreamRequest, UpstreamRetry } from './upstream-types'
/** A stream that stalls must not hold the request open forever. */
export const FIRST_CHUNK_TIMEOUT_MS = 60_000

export const IDLE_CHUNK_TIMEOUT_MS = 90_000

export const ERROR_BODY_MAX_BYTES = 4 * 1024

export const ONCE_BODY_MAX_BYTES = 4 * 1024 * 1024

/** The backoff a retry starts from, how far it may grow, and the longest wait a `Retry-After` can ask. */
export const RETRY_BASE_MS = 400

export const RETRY_MAX_MS = 8_000

export const RETRY_AFTER_CAP_MS = 30_000

/**
 * One request to a provider, with the caller's retry policy applied to it.
 *
 * The retry lives here rather than in the runner because it is a fact about the wire — the request never
 * reached a model, or was refused before one byte of an answer came back — and every caller that talks to
 * a provider gets the same behaviour for free. The one thing it will not do is repeat a call that has
 * already streamed: `produced` is set by the first event yielded, and a failure after it is the turn's own
 * to report rather than something to paper over with a second answer.
 */
/**
 * One non-streaming completion, for the recovery path after a stream timed out twice.
 *
 * The three wires speak three shapes. A recovery is the fallback for a reader waiting on words, not a
 * second agent step, so a tool call in the answer is ignored rather than executed.
 */
export interface OnceAnswer {
  text: string
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
}

/**
 * A clock for the one non-streaming call of an attempt.
 *
 * The recovery runs after both streaming attempts timed out, and the turn's own signal has no deadline:
 * a provider that accepts the connection and never answers had nothing left to stop it, so the reader
 * watched a spinner forever. The guard borrows the stream's first-chunk deadline and also follows the
 * turn's own cancellation.
 */
export function onceSignal(request: UpstreamRequest): { signal: AbortSignal, clear: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('The non-streaming recovery timed out.')), FIRST_CHUNK_TIMEOUT_MS)
  const onAbort = () => controller.abort(request.signal.reason)
  if (request.signal.aborted) onAbort()
  else request.signal.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer)
      request.signal.removeEventListener('abort', onAbort)
    },
  }
}

/**
 * Whether a second attempt could plausibly answer where the first did not.
 *
 * Everything the provider says about its own availability, its rate, or the key is worth repeating. What
 * it says about the request is not: a body it refused on its own terms will be refused again, and the
 * caller's fallback chain is the place that decides what to do about a model it does not know.
 */
export function retryable(error: unknown): boolean {
  if (!(error instanceof UpstreamError)) return false
  return error.kind !== 'bad-request' && error.kind !== 'unsupported'
}

/**
 * The key the next attempt is sent with, or null when there is nothing left to change.
 *
 * A ring of one hands the same key back, and repeating a rejection that names the key is only a wait: the
 * two kinds that mean "this key is spent" therefore stop here rather than burning the caller's budget on
 * attempts that cannot succeed. A rate limit is the exception, because it is about the moment rather than
 * the key, and a moment passes.
 */
export async function nextAttemptKey(
  error: unknown,
  retry: UpstreamRetry | undefined,
  current: string,
): Promise<string | null> {
  const spent = error instanceof UpstreamError && (error.kind === 'auth' || error.kind === 'quota')
  if (!retry?.rotateKey) return spent ? null : current
  const next = await retry.rotateKey()
  return next === current && spent ? null : next
}

/** How long to wait before an attempt, with jitter so a fleet of turns does not retry in lockstep. */
export function backoffMs(attempt: number, retry: UpstreamRetry | undefined, error: unknown): number {
  const after = error instanceof UpstreamError ? error.retryAfterMs : undefined
  if (after !== undefined) return Math.min(after, RETRY_AFTER_CAP_MS)
  const base = Math.max(0, retry?.baseMs ?? RETRY_BASE_MS)
  const scaled = Math.min(base * 2 ** attempt, RETRY_MAX_MS)
  return scaled + Math.random() * scaled * 0.25
}

/** A pause a reader's stop can cut short, so a retry never outlives the turn it belongs to. */
export function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AbortError())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new AbortError())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

// --------------------------------------------------------------------- fetch

export interface PreparedRequest {
  url: string
  init: RequestInit
}

export async function postStream(prepared: PreparedRequest, signal: AbortSignal): Promise<Response> {
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal.reason)
  if (signal.aborted) onAbort()
  else signal.addEventListener('abort', onAbort, { once: true })
  const detach = () => signal.removeEventListener('abort', onAbort)
  let timedOut = false
  let keepBody = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('The provider did not answer in time.'))
  }, FIRST_CHUNK_TIMEOUT_MS)
  try {
    const response = await fetch(prepared.url, { ...prepared.init, signal: controller.signal })
    if (isRedirectResponse(response)) {
      throw new UpstreamError('unreachable', 'The provider answered with a redirect, which the assistant refuses to follow')
    }
    if (!response.ok) {
      const failure = await describeFailure(response, controller.signal)
      throw failure
    }
    if (!response.body) {
      throw new UpstreamError('unreachable', 'The provider returned an empty response body')
    }
    // The listener stays attached for the life of the body: a reader who closes the tab has to stop the
    // download, not merely the request that started it. Detaching after the headers arrived would leave
    // the model writing into a stream nobody reads until the idle timer gave up.
    keepBody = true
    return response
  } catch (error) {
    if (signal.aborted) throw new AbortError()
    if (timedOut) throw new UpstreamError('timeout', 'The provider did not answer in time.')
    if (error instanceof UpstreamError) throw error
    throw new UpstreamError('unreachable', error instanceof Error ? error.message : 'The provider could not be reached')
  } finally {
    clearTimeout(timer)
    if (!keepBody) detach()
  }
}

/** A name the runner can branch on without reading a message string. */
export class AbortError extends Error {
  constructor() {
    super('aborted')
    this.name = 'AbortError'
  }
}

/**
 * The provider's own reason, taken out of its body and made safe to show.
 *
 * A 400 almost always names the field it objected to — `max_tokens must be ≤ 8192` is the difference
 * between a reader fixing a setting and a reader guessing for an hour — and dropping it left a dead-end
 * sentence with nothing to act on. Only the structured error field is read, never the raw body: a relay
 * can put anything in there, so this is a short single line of plain text, not a quotation.
 */
export function providerReason(body: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  const nested = record.error && typeof record.error === 'object'
    ? (record.error as Record<string, unknown>).message
    : undefined
  const said = nested ?? record.message ?? record.detail
  if (typeof said !== 'string' || !said.trim()) return null
  const oneLine = said.replace(/[\u0000-\u001f\u2028\u2029]+/g, ' ').trim()
  return oneLine.length > 240 ? `${oneLine.slice(0, 240)}…` : oneLine
}

export async function describeFailure(response: Response, signal: AbortSignal): Promise<UpstreamError> {
  // The reason is parsed before truncation: a long provider message cut mid-string is not JSON any more,
  // and the reader would be told only the status. Only the reason itself is shortened afterwards.
  let text = ''
  try {
    const bytes = await readBoundedBytes(response.body, {
      maxBytes: ERROR_BODY_MAX_BYTES,
      tooLarge: () => new Error('The provider returned an oversized error body.'),
    })
    text = new TextDecoder().decode(bytes)
  } catch (error) {
    if (signal.aborted) throw error
  }
  const lower = text.toLowerCase()
  const after = retryAfterMs(response)
  if (response.status === 401 || response.status === 403) {
    return new UpstreamError('auth', 'The provider rejected the API key.', response.status)
  }
  if (response.status === 429) {
    const quota = /quota|exhausted|insufficient|billing|balance/.test(lower)
    return new UpstreamError(quota ? 'quota' : 'rate', quota
      ? 'The provider reports the account is out of quota.'
      : 'The provider is rate-limiting this account. Try again shortly.', response.status, after)
  }
  // An outage is an outage: a 5xx body that happens to mention the model is not a wrong model id, and
  // asking the reader to fix their model setting for a provider failure sends them to the wrong screen.
  if (response.status >= 500) {
    return new UpstreamError('unreachable', `The provider is unavailable (${response.status}).`, response.status, after)
  }
  // Only a phrase that actually says the model is unknown. The bare word `model` appears in every
  // provider's error envelope, so matching it here used to turn a tool-schema 400 into "wrong model".
  if (response.status === 404 || /(no such|unknown|unsupported|invalid|unrecognized) model|model (?:not found|does not exist|is not supported|not supported)/.test(lower)) {
    return new UpstreamError('unsupported', `The provider does not know that model (${response.status}).`, response.status)
  }
  const reason = providerReason(text)
  return new UpstreamError('bad-request', reason
    ? `The provider rejected the request (${response.status}): ${reason}`
    : `The provider rejected the request (${response.status}).`, response.status)
}

/**
 * How long the provider asked the caller to wait, in ms.
 *
 * The header is either a number of seconds or an HTTP date, and both are seen in the wild. A value that is
 * neither is ignored rather than guessed at, because a wrong number here would be worse than the backoff.
 */
export function retryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get('retry-after')?.trim()
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const at = Date.parse(raw)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined
}

/**
 * Reads a server-sent-events body, yielding each frame's `data:` payload.
 *
 * Frames are split on the blank line rather than per line, because a JSON payload may itself contain a
 * newline inside a string; and an idle stream is cancelled, so a provider that stops answering cannot
 * hold a reader's conversation open.
 */
export async function* readSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  /** Overridable so a stalled-stream test does not have to sit on the real minute-long timer. */
  timeouts: { first?: number, idle?: number } = {},
): AsyncGenerator<string> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  const firstMs = timeouts.first ?? FIRST_CHUNK_TIMEOUT_MS
  const idleMs = timeouts.idle ?? IDLE_CHUNK_TIMEOUT_MS
  let buffer = ''
  let idle: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  const arm = (ms: number) => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(() => {
      timedOut = true
      void reader.cancel().catch(() => {})
    }, ms)
  }
  try {
    arm(firstMs)
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        // A cancel from the idle timer arrives as an ordinary end of stream. Reported as one, a
        // provider that went silent would save a half answer as if it were the whole answer.
        if (timedOut) throw new UpstreamError('timeout', 'The provider stopped answering before the end.')
        break
      }
      arm(idleMs)
      // Some gateways frame their events with CRLF; a blank line is a blank line either way, and a
      // carriage return surviving into a `data:` payload would only break the JSON parse after it.
      // The whole buffer is normalised because a CRLF pair can be split across two chunks.
      buffer = (buffer + value).replace(/\r\n/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (data && data !== '[DONE]') yield data
        boundary = buffer.indexOf('\n\n')
      }
    }
  } catch (error) {
    if (signal.aborted || error instanceof Error && error.name === 'AbortError') throw new AbortError()
    throw error
  } finally {
    if (idle) clearTimeout(idle)
    try {
      reader.releaseLock()
    } catch {
      /* the stream was already released by the cancel above */
    }
  }
}

export function vettedUrl(endpoint: string): URL {
  try {
    return assertRelayableEndpoint(endpoint)
  } catch (error) {
    throw new UpstreamError('bad-request', error instanceof Error ? error.message : 'Invalid provider address')
  }
}

export function jsonHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...extra,
  }
  // Only the allowlisted names survive, so a caller cannot smuggle a cookie or an origin header upstream.
  return pickRelayHeaders({ ...headers, authorization: apiKey ? `Bearer ${apiKey}` : '' }) as Record<string, string>
}

// -------------------------------------------------------------------- OpenAI

/** The thinking shape this request has to satisfy: the reader's pin, or what the address and model say. */
export function dialectOf(protocol: AssistantProtocol, request: UpstreamRequest): ReasoningDialect {
  return reasoningDialect(protocol, request.baseUrl, request.model, request.reasoningDialect)
}

export function numberOr(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

export function parseArgs(raw: string): unknown {
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    // A truncated argument object is reported as an empty call, which the executor rejects by name and
    // the model sees as a tool error — better than feeding it a half-parsed object.
    return {}
  }
}

export function parseFrame(data: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(data)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}
