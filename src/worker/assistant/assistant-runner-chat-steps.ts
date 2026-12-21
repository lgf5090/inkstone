
import type { AssistantProtocol, AssistantSource, ChatStreamEvent } from '@shared/assistant'
import { fetchOnce, streamUpstream, type ToolCallRecord, type UpstreamRequest, type UpstreamStopReason } from './upstream'
import { MAX_SOURCE_URL_CHARS, MAX_TOOL_SIGNATURE_CHARS, MAX_TURN_SOURCES } from './assistant-runner-config'
import { worthAnotherModel } from './assistant-runner-helpers'
import type { ResolvedCall } from './assistant-runner-types'
import { AssistantRunnerChatConversation } from './assistant-runner-chat-conversation'
export abstract class AssistantRunnerChatSteps extends AssistantRunnerChatConversation {

  /**
   * File one page this turn leaned on, first-found first-kept.
   *
   * Neither the number of citations nor the length of one is the runner's choice — a vendor names what it
   * names, and some name a chunk per paragraph — while the list is written onto the answer row and carried
   * every time the thread opens. So it is bounded where it is collected, at the same bounds the row is read
   * back under, and the pages that came first are the ones the answer was actually built on.
   */
  collectSource(source: AssistantSource): void {
    if (this.turnSources.size >= MAX_TURN_SOURCES) return
    const url = source.url.slice(0, MAX_SOURCE_URL_CHARS)
    if (!url || this.turnSources.has(url)) return
    this.turnSources.set(url, { ...source, url })
  }

  /**
   * One model call.
   *
   * Text and reasoning are yielded straight through so the reader watches the answer arrive, while the
   * calls are collected into the array the caller inspects afterwards — a tool call cannot be run in
   * the middle of its own stream, because the arguments are still arriving.
   */
  async *step(
    protocol: AssistantProtocol,
    request: UpstreamRequest,
    calls: ToolCallRecord[],
    usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number },
  ): AsyncGenerator<ChatStreamEvent> {
    for await (const event of streamUpstream(protocol, request)) {
      if (event.type === 'text') {
        yield { type: 'text', delta: event.delta }
        continue
      }
      if (event.type === 'reasoning') {
        yield { type: 'reasoning', delta: event.delta }
        continue
      }
      if (event.type === 'usage') {
        // A provider reports the running total for the message it is talking about, and plenty of relays
        // repeat that total on every chunk: added up, one step would be charged once per frame. The pair
        // this step last claimed is what it spent, and the turn's total stays a sum — every step sends its
        // own prompt again, and each of those is real spend.
        usage.inputTokens = Math.max(usage.inputTokens, event.inputTokens)
        usage.outputTokens = Math.max(usage.outputTokens, event.outputTokens)
        usage.cachedInputTokens = Math.max(usage.cachedInputTokens, event.cachedInputTokens ?? 0)
        continue
      }
      // The cap signal is the runner's own business: the client has no event for it, and what the
      // reader needs to know arrives as the notice on the stored turn.
      if (event.type === 'truncated') {
        this.turnTruncated = true
        continue
      }
      // The same for a stop the provider chose: the wire names it, the stored row says why.
      if (event.type === 'stop-reason') {
        this.turnBlocked = event.reason
        continue
      }
      // What a search found. Collected as it arrives rather than at the end because the vendor reports
      // it beside the text it feeds; Gemini repeats its whole list on every frame, so the same page
      // would otherwise be listed a dozen times.
      if (event.type === 'sources') {
        for (const source of event.sources) this.collectSource(source)
        continue
      }
      calls.push({
        id: event.id,
        name: event.name,
        args: event.args,
        result: '',
        error: false,
        ...(event.signature ? { signature: event.signature.slice(0, MAX_TOOL_SIGNATURE_CHARS) } : {}),
      })
    }
  }

  /**
   * One step, walked down the chain until a model answers it.
   *
   * A model that cannot be reached at all — the vendor has retired it, the service is down, the account's
   * keys are all spent — is the case the reader's fallback exists for, and the next candidate is tried. The
   * two things that stop that are the ones that would make it dishonest: a failure *after* words have been
   * streamed, which cannot be taken back, and a failure that is about the request itself, which the next
   * model would refuse just as flatly.
   *
   * What a failed attempt produced is rolled back with it. A trace, a set of search results, a truncation
   * flag or a stop reason left behind by an attempt that never answered would be attributed to the model
   * that did, and the turn would report a cap it was never cut off at.
   */
  async *stepWithFailover(
    candidates: readonly ResolvedCall[],
    served: { current: ResolvedCall },
    requestFor: (entry: ResolvedCall, apiKey: string, signal: AbortSignal) => UpstreamRequest,
    calls: ToolCallRecord[],
    usage: { inputTokens: number, outputTokens: number, cachedInputTokens: number },
    preferOnce = false,
  ): AsyncGenerator<ChatStreamEvent> {
    let failure: unknown = null
    for (const entry of candidates) {
      const sourcesBefore = new Set(this.turnSources.keys())
      const truncatedBefore = this.turnTruncated
      const blockedBefore = this.turnBlocked
      let spoke = false
      // One recovery attempt per entry, and only before a word has been streamed: a failed request that
      // already showed text cannot be taken back, so the reader is not shown two versions of the same
      // answer. The retry is still a stream; only a third failure after both streams timed out falls
      // back to the wire's non-streaming shape, if the reader allowed recovery.
      for (let attempt = 1; attempt <= (this.settings.autoRecover ? 2 : 1); attempt++) {
        // Per-attempt, not per-entry: a retry must not inherit the calls or tokens a timed-out attempt
        // had already collected before it failed.
        const attemptCalls: ToolCallRecord[] = []
        const attemptUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
        const timed = this.attemptSignal()
        try {
          const apiKey = await this.signKey(entry.provider, entry.model.model)
          // An Agent that turned streaming off answers a tool-less step in one request. A step with tools
          // stays streamed: the non-streaming door returns words, not the calls the loop exists to run.
          if (preferOnce) {
            const once = await fetchOnce(entry.call.protocol, requestFor(entry, apiKey, timed.signal))
            if (once.text.trim()) {
              usage.inputTokens += once.inputTokens
              usage.outputTokens += once.outputTokens
              usage.cachedInputTokens += once.cachedInputTokens ?? 0
              served.current = entry
              yield { type: 'text', delta: once.text }
              if (once.inputTokens || once.outputTokens) {
                yield { type: 'usage', usage: once.cachedInputTokens ? { inputTokens: once.inputTokens, outputTokens: once.outputTokens, cachedInputTokens: once.cachedInputTokens } : { inputTokens: once.inputTokens, outputTokens: once.outputTokens } }
              }
              return
            }
          }
          for await (const event of this.step(entry.call.protocol, requestFor(entry, apiKey, timed.signal), attemptCalls, attemptUsage)) {
            spoke = true
            yield event
          }
          // Only a call that got through is charged, and only its calls and counters are kept.
          usage.inputTokens += attemptUsage.inputTokens
          usage.outputTokens += attemptUsage.outputTokens
          usage.cachedInputTokens += attemptUsage.cachedInputTokens ?? 0
          calls.push(...attemptCalls)
          served.current = entry
          return
        } catch (error) {
          failure = error
          // A reader's stop is not a failure to retry; neither is a failure after words were shown.
          if (this.turnSignal?.aborted || spoke) throw error
          if (attempt === 2 && timed.timedOut() && this.settings.autoRecover) {
            this.rollbackAttempt(sourcesBefore, truncatedBefore, blockedBefore)
            try {
              const apiKey = await this.signKey(entry.provider, entry.model.model)
              const once = await fetchOnce(entry.call.protocol, requestFor(entry, apiKey, this.turnSignal ?? new AbortController().signal))
              if (once.text.trim()) {
                usage.inputTokens += once.inputTokens
                usage.outputTokens += once.outputTokens
                usage.cachedInputTokens += once.cachedInputTokens ?? 0
                served.current = entry
                yield { type: 'text', delta: once.text }
                if (once.inputTokens || once.outputTokens) {
                  yield { type: 'usage', usage: once.cachedInputTokens ? { inputTokens: once.inputTokens, outputTokens: once.outputTokens, cachedInputTokens: once.cachedInputTokens } : { inputTokens: once.inputTokens, outputTokens: once.outputTokens } }
                }
                return
              }
            } catch {
              // The non-streaming door failed too; the model's own failure is reported below.
            }
          }
          if (attempt === 1 && timed.timedOut() && this.settings.autoRecover) {
            // The recovery attempt is the next loop iteration; the rollback happens before it so a
            // trace or source list from the timed-out attempt cannot be attributed to the retry.
            this.rollbackAttempt(sourcesBefore, truncatedBefore, blockedBefore)
            continue
          }
          if (!worthAnotherModel(error)) throw error
          this.rollbackAttempt(sourcesBefore, truncatedBefore, blockedBefore)
          break
        } finally {
          timed.clear()
        }
      }
    }
    throw failure ?? new Error('No model in the fallback chain could answer.')
  }

  /**
   * One attempt's cancellation: the reader's own stop, plus the configured request timeout.
   *
   * The two are combined by hand rather than with `AbortSignal.any` because the timeout has to be
   * distinguishable from a stop: a stop is final, a timeout may be retried once.
   */
  attemptSignal(): { signal: AbortSignal, clear: () => void, timedOut: () => boolean } {
    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort(this.turnSignal?.reason)
    if (this.turnSignal?.aborted) onAbort()
    else this.turnSignal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('The request timed out.'))
    }, this.settings.requestTimeoutMs)
    return {
      signal: controller.signal,
      clear: () => {
        clearTimeout(timer)
        this.turnSignal?.removeEventListener('abort', onAbort)
      },
      timedOut: () => timedOut,
    }
  }

  rollbackAttempt(sourcesBefore: Set<string>, truncatedBefore: boolean, blockedBefore: UpstreamStopReason | null): void {
    for (const url of this.turnSources.keys()) if (!sourcesBefore.has(url)) this.turnSources.delete(url)
    this.turnTruncated = truncatedBefore
    this.turnBlocked = blockedBefore
  }
}
