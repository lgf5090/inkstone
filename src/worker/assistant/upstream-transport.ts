/** Upstream protocol dispatch for one-shot calls and streaming turns. */
import { type AssistantProtocol } from '@shared/assistant'
import { fetchAnthropicOnce, streamAnthropic } from './upstream-anthropic'
import { fetchGeminiOnce, streamGemini } from './upstream-gemini'
import { fetchOpenAiOnce, streamOpenAi } from './upstream-openai'
import { backoffMs, nextAttemptKey, retryable, wait } from './upstream-shared'
import { UpstreamError } from './upstream-types'
import type { OnceAnswer } from './upstream-shared'
import type { UpstreamEvent, UpstreamRequest } from './upstream-types'
/** The non-streaming door for whichever wire the entry was called on. */
export function fetchOnce(protocol: AssistantProtocol, request: UpstreamRequest): Promise<OnceAnswer> {
  if (protocol === 'anthropic') return fetchAnthropicOnce(request)
  if (protocol === 'gemini') return fetchGeminiOnce(request)
  return fetchOpenAiOnce(request)
}

export async function* streamUpstream(
  protocol: AssistantProtocol,
  request: UpstreamRequest,
): AsyncGenerator<UpstreamEvent> {
  const attempts = Math.max(0, request.retry?.attempts ?? 0)
  let apiKey = request.apiKey
  for (let attempt = 0; ; attempt++) {
    let produced = false
    try {
      for await (const event of streamOnce(protocol, { ...request, apiKey })) {
        if (!produced) {
          produced = true
          // The first frame goes out before the log row is written: a reader waits for the answer, not
          // for the bookkeeping. The runner holds the row's promise and awaits it before the turn ends.
          try {
            const bookkeeping = request.retry?.onAttemptSucceeded?.(apiKey, request)
            if (bookkeeping) void Promise.resolve(bookkeeping).catch(() => {
              // Bookkeeping must not cost an answer that has already started arriving.
            })
          } catch {
            // A synchronous failure in the hook must not cost the answer either.
          }
        }
        yield event
      }
      return
    } catch (error) {
      // Every failed attempt is reported, including one that will not be retried: a key that is refused
      // once is still the key that was refused, and the retry path is where that is still known.
      if (error instanceof UpstreamError) await request.retry?.onAttemptFailed?.(error, apiKey, request)
      if (produced || attempt >= attempts || !retryable(error)) throw error
      const next = await nextAttemptKey(error, request.retry, apiKey)
      // Null is "no other key to try", which is what a rejection naming the key itself comes to when the
      // ring holds only the one that was just refused.
      if (next === null) throw error
      await wait(backoffMs(attempt, request.retry, error), request.signal)
      apiKey = next
    }
  }
}

export async function* streamOnce(
  protocol: AssistantProtocol,
  request: UpstreamRequest,
): AsyncGenerator<UpstreamEvent> {
  switch (protocol) {
    case 'anthropic':
      return yield* streamAnthropic(request)
    case 'gemini':
      return yield* streamGemini(request)
    default:
      return yield* streamOpenAi(request)
  }
}
