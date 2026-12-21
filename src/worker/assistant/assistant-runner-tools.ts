/** Tool calls, model chain, attempts, leases, quotas and naming. */
import { clipMusicClientEffect, isToolEffectEnvelope, toolPayloadText } from '@shared/assistant'
import type { ChatStreamEvent, ToolActivity } from '@shared/assistant'
import { estimateTokens } from '@shared/assistant'
import { namingPrompt, promptCatalog, summarizerPrompt } from '@shared/assistant-prompt'
import type { ProviderRow } from './store'
import { noteCitationsFromTool } from './note-citations'
import { ToolExecutor } from './tools'
import { AbortError, streamUpstream, type ToolCallRecord, type UpstreamRequest, type UpstreamRetry } from './upstream'
import { webSearchSources } from './web-search'
import { loadModelAndProvider, modelEndpoint } from './model-config'
import { runOneShot, OneShotError } from './one-shot'
import { pickModelForTurn } from '@shared/assistant-routing'
import { MAX_FALLBACK_MODELS, NAMING_DEADLINE_MS, NAMING_MAX_OUTPUT_TOKENS, SUMMARIZE_DEADLINE_MS, TOOL_CONCURRENCY, UPSTREAM_RETRY_ATTEMPTS } from './assistant-runner-config'
import { LOG_BODY_LIMIT, MODEL_COOLDOWN_MS, artifactChangeFromTool, cooldownFor, detailFor, parseNaming } from './assistant-runner-helpers'
import type { HistoryEntry, ResolvedCall, TurnInput } from './assistant-runner-types'
import { AssistantRunnerChat } from './assistant-runner-chat'
export abstract class AssistantRunnerTools extends AssistantRunnerChat {

  /**
   * Run one step's calls with a bounded overlap, reporting each as it finishes.
   *
   * The transcript is written in the order the model asked for, and that is the order that matters: a
   * result list that arrived shuffled would be read back on the next step as a different set of calls than
   * the one the model made. It holds because the slots were made in that order and each task fills its own
   * — nothing a late tool does can move an earlier one. What lands in completion order is only the chips the
   * reader watches, which is the order that means something to them: which of the three lookups answered.
   *
   * Two things the overlap must not break. A call that fails is that call's own error and takes nothing
   * else down with it, and every task here resolves whatever happens inside it, because a promise nobody is
   * left waiting on becomes an unhandled rejection the reader cannot attribute. And a stop in the middle of
   * a step ends the step: calls not yet started are never started, and ones in the air are not written into
   * a turn that is being filed as cancelled.
   *
   * The budgets and the duplicate-call refusal survive the batching for one specific reason, worth keeping
   * true if this is ever edited: `ToolExecutor.execute` checks and records a call synchronously, before its
   * first `await`, and the calls are handed out in order. So a repeated signature or a spent call budget is
   * refused on exactly the call it was refused on when the step ran one at a time.
   */
  async *runCalls(
    executor: ToolExecutor,
    calls: ToolCallRecord[],
    tools: ToolActivity[],
    stopped: () => boolean,
  ): AsyncGenerator<ChatStreamEvent> {
    const activities = calls.map((call): ToolActivity => ({
      // What the model asked for travels with the chip, so a thread opened tomorrow can still answer
      // "what did it search for". It is the same text the model produced, clipped by the shared cap.
      id: call.id,
      name: call.name,
      status: 'running',
      args: toolPayloadText(call.args),
      ...(call.signature ? { signature: call.signature } : {}),
    }))
    tools.push(...activities)
    for (const activity of activities) yield { type: 'tool', tool: { ...activity } }

    let next = 0
    let abandoned = false
    const running = new Map<number, Promise<number>>()
    // The draft each finished call changed, so the loop can put it on the wire as its own frame. A map
    // keyed by the call's position keeps a slow call from being attributed to a faster one beside it.
    const artifactChanges = new Map<number, { id: string, change: 'created' | 'updated' }>()

    const runOne = async (index: number): Promise<void> => {
      const call = calls[index]!
      const activity = activities[index]!
      try {
        const result = await executor.execute(call.name, call.args, call.id)
        // The reader went away while this was in the air. The tool's effect may already be real — nothing
        // here can cancel a call mid-flight — but its answer does not go into a turn that is closing.
        if (abandoned) return
        // A playback tool answers with an envelope: the effect is for the reader's tab, and the value the
        // model reads is the ordinary result beside it. Everything below sees the latter, so an envelope
        // never reaches a citation reader or the wire as the tool's answer. Only the first-party music
        // namespace may carry one — an external tool's result is somebody else's JSON, not a press on the
        // reader's player.
        const envelope = call.name.startsWith('music_') && isToolEffectEnvelope(result) ? result : null
        const toolResult = envelope ? envelope.result ?? { ok: true } : result
        call.result = JSON.stringify(toolResult ?? null)
        call.error = false
        const artifactChange = artifactChangeFromTool(call.name, toolResult)
        if (artifactChange) {
          activity.artifactId = artifactChange.id
          artifactChanges.set(index, artifactChange)
        }
        // The notes this call read are cited beside the answer. Collected here rather than inside the
        // tool so there is one owner of the list: a failover that discards this attempt's calls takes
        // its citations with it, because they live in the same map.
        for (const source of noteCitationsFromTool(call.name, toolResult)) this.collectSource(source)
        // A search the worker ran itself joins the same list as one a vendor ran on its own server, so the
        // chips under the answer do not care which wire the pages came from.
        for (const source of webSearchSources(call.name, toolResult)) this.collectSource(source)
        if (envelope) activity.effect = clipMusicClientEffect(envelope.effect)
        // What came back, kept beside the arguments above. The `result` sent to the model stays the
        // compact JSON the wire wants; what the reader is shown is the tool's own text where the tool
        // returned text, because a quoted JSON string is not what the search returned.
        activity.result = toolPayloadText(toolResult)
        const approval = executor.approvalFor(call.id)
        if (approval) activity.approval = (await this.store.getPendingAction(approval.id)) ?? undefined
      } catch (error) {
        if (abandoned) return
        const reason = error instanceof Error ? error.message : 'The tool failed.'
        executor.recordFailure(call.name)
        call.result = JSON.stringify({ error: reason })
        call.error = true
        call.args = call.args ?? {}
        activity.error = reason.slice(0, 300)
      }
      activity.status = call.error ? 'error' : 'success'
      activity.detail = detailFor(call.args)
    }

    // A task runs straight from taking its slot to its first `await`, so handing the pool the calls in the
    // model's own order is what keeps the executor's own checks in that order too.
    const dispatch = () => {
      while (!abandoned && running.size < TOOL_CONCURRENCY && next < calls.length) {
        const index = next++
        running.set(index, runOne(index).then(() => index))
      }
    }
    dispatch()
    while (running.size > 0) {
      const finished = await Promise.race(running.values())
      running.delete(finished)
      dispatch()
      if (stopped()) abandoned = true
      if (abandoned) continue
      const artifactChange = artifactChanges.get(finished)
      if (artifactChange) {
        const artifact = await this.store.getArtifact(artifactChange.id)
        if (artifact) yield { type: 'artifact', artifact, change: artifactChange.change }
      }
      yield { type: 'tool', tool: { ...activities[finished]! } }
    }
    // The loop above only empties once everything that was started has settled, so nothing is left running
    // behind this; what was never started is dropped rather than run into a conversation nobody reads.
    if (abandoned) {
      for (const activity of activities) {
        if (activity.status !== 'running') continue
        activity.status = 'error'
        activity.error = 'The reader stopped this turn before the tool finished.'
      }
      throw new AbortError()
    }
  }

  /**
   * The models this turn may be answered by, in the order they will be tried.
   *
   * The reader's own choice comes first and each model may name the one behind it. The walk stops at a
   * model already in the chain, which is what two models naming each other would otherwise become, and at
   * a model that has since been turned off or deleted — a dangling name is skipped rather than followed
   * into a failure the reader cannot see the cause of.
   */
  async modelChain(primary: ResolvedCall): Promise<ResolvedCall[]> {
    const chain: ResolvedCall[] = [primary]
    const seen = new Set([primary.model.id])
    while (chain.length < MAX_FALLBACK_MODELS) {
      const nextId = chain[chain.length - 1]!.model.fallbackModelId
      if (!nextId || seen.has(nextId)) break
      seen.add(nextId)
      const model = await this.store.getModel(nextId)
      if (!model || !model.enabled) break
      const provider = await this.store.providerRecord(model.providerId)
      if (!provider) break
      chain.push({ model, provider, call: modelEndpoint(model, provider) })
    }
    return chain
  }

  /**
   * The key this call signs with, taken from the provider's ring and marked as just used.
   *
   * Marking it is what makes the rotation rotate: the next call sorts the least recently used key first,
   * so a turn that takes several steps spreads across the ring instead of pinning the first one.
   */
  async signKey(provider: ProviderRow, model?: string, refused?: ReadonlySet<string>): Promise<string> {
    // The caller's copy is the turn's opening snapshot. A retry has to see the `key_last_used_at` the
    // previous attempt just wrote, or the ring hands back the same key the provider refused and the
    // transport reads "nothing else to try" from a ring it never actually rotated.
    const fresh = await this.store.providerRecord(provider.id) ?? provider
    const picked = await this.store.pickProviderKey(fresh, model, refused)
    if (!picked) return ''
    await this.store.markProviderKeyUsed(provider.id, picked.keyId)
    // Kept for the length of this turn only: the request carries the key, not the row it came from, and
    // this is what lets a refusal be charged to the key that earned it.
    this.signedKeyIds.set(picked.key, picked.keyId)
    this.attemptStartedAt.set(picked.key, Date.now())
    return picked.key
  }

  /**
   * The retry policy every call to a provider is made under.
   *
   * A second attempt is signed with a fresh key, which is the whole point of the reader's ring: a 429 or a
   * 401 on one key is answered by the next one, and the ring hands out the least recently used so a retry
   * does not land on the key that just failed.
   *
   * A refusal is also written onto that key's row, which is the only way the settings screen can say which
   * one of several keys is broken. Only the failures a key can be blamed for are recorded: an unreachable
   * host or a malformed request says nothing about the key, and counting it would send the reader to the
   * wrong row.
   */
  /** Milliseconds since this key was signed for the attempt in flight, or null when untimed. */
  elapsedFor(apiKey: string): number | null {
    const started = this.attemptStartedAt.get(apiKey)
    return started ? Date.now() - started : null
  }

  /**
   * One line in the attempt log.
   *
   * Never throws: a log that breaks a turn is worse than a gap in it. The label is left empty because the
   * runner never reads key rows — the hint and the id are what a reader searches by.
   */
  async logAttempt(entry: {
    provider: ProviderRow, model?: string, apiKey: string, keyId: string, ok: boolean,
    httpStatus?: number | null, errorKind?: string | null, errorMessage?: string | null,
    latencyMs?: number | null, request?: UpstreamRequest,
  }): Promise<string | null> {
    try {
      return await this.store.recordRequestLog({
        providerId: entry.provider.id,
        providerLabel: entry.provider.label,
        keyId: entry.keyId,
        keyLabel: '',
        keyHint: entry.apiKey.slice(-4),
        modelLabel: entry.model ?? '',
        modelId: entry.model ?? '',
        conversationId: this.logConversationId,
        attempt: ++this.logAttemptNumber,
        operation: 'chat',
        ok: entry.ok,
        httpStatus: entry.httpStatus ?? null,
        errorKind: entry.errorKind ?? null,
        errorMessage: entry.errorMessage ?? null,
        latencyMs: entry.latencyMs ?? null,
        requestBody: this.describeRequest(entry.request),
      })
    } catch {
      return null
    }
  }

  /**
   * The request as the reader asked to keep it, or null when they did not.
   *
   * Truncated to a readable size: a body is here to answer "what did we actually send", and a 40k-token
   * transcript pasted into a log row answers that no better than its first few thousand characters.
   */
  describeRequest(request?: UpstreamRequest): string | null {
    if (!request || !this.settings.logRequestBodies) return null
    try {
      const body = JSON.stringify({
        model: request.model,
        system: request.system,
        turns: request.turns,
        tools: request.tools?.map((tool) => tool.name ?? tool),
      })
      return body.length > LOG_BODY_LIMIT ? `${body.slice(0, LOG_BODY_LIMIT)}…` : body
    } catch {
      return null
    }
  }

  /** Writes the tokens onto the line the successful attempt opened, then forgets it. */
  async finishAttemptLog(usage: {
    inputTokens: number, outputTokens: number, cachedInputTokens?: number,
  }): Promise<void> {
    // The row is written beside the answer rather than before its first frame. This is the point where
    // the turn cannot finish without the id it has to fill in, so it waits for the pending write here.
    const pending = this.lastAttemptLog
    if (!pending) return
    this.lastAttemptLog = null
    try {
      const id = await pending
      if (!id) return
      await this.store.finishRequestLog(id, {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cachedInputTokens: usage.cachedInputTokens ?? 0,
      })
    } catch {
      // A missing token count on one line is not worth failing a finished answer over.
    }
  }

  retryFor(provider: ProviderRow, model?: string): UpstreamRetry {
    // A key refused during this turn steps aside for the rest of it. The provider's own key has no row
    // where a refusal can be recorded, and sticky ordering would otherwise hand it back on every retry.
    const refused = new Set<string>()
    return {
      attempts: UPSTREAM_RETRY_ATTEMPTS,
      rotateKey: async () => await this.signKey(provider, model, refused),
      onAttemptFailed: async (error, apiKey, request) => {
        await this.logAttempt({
          provider, model, apiKey,
          keyId: this.signedKeyIds.get(apiKey) ?? '',
          ok: false,
          httpStatus: error.status ?? null,
          errorKind: error.kind,
          errorMessage: error.message,
          latencyMs: this.elapsedFor(apiKey),
          request,
        })
        // `has`, not the value: the provider's own key is named by the empty string, and it can still be
        // the key a model was not entitled to.
        if (!this.signedKeyIds.has(apiKey)) return
        const keyId = this.signedKeyIds.get(apiKey)!
        // A failure that names the request rather than the credential is narrowed to this model. The key
        // may serve every other model it is entitled to, and cooling it whole would idle a working key.
        if (model && (error.kind === 'bad-request' || error.kind === 'unsupported')) {
          try {
            await this.store.recordKeyModelCooldown(keyId, provider.id, model, MODEL_COOLDOWN_MS)
          } catch {
            // Same rule as below: the turn still reports the provider's own error.
          }
          return
        }
        if (error.kind !== 'auth' && error.kind !== 'quota' && error.kind !== 'rate') return
        refused.add(keyId)
        try {
          await this.store.recordProviderKeyError(keyId, `${error.kind}: ${error.message}`, cooldownFor(error))
        } catch {
          // A diagnostic must not replace the failure it was describing: the turn still reports the
          // provider's own error, and the next failure will try to record itself again.
        }
      },
      onAttemptSucceeded: (apiKey, request) => {
        // Started, not awaited: the transport hands the first frame to the reader before this finishes.
        // The turn's finish step awaits the promise, so an answer cannot outrun its own token count.
        this.lastAttemptLog = (async () => {
          const id = await this.logAttempt({
            provider, model, apiKey,
            keyId: this.signedKeyIds.get(apiKey) ?? '',
            ok: true,
            latencyMs: this.elapsedFor(apiKey),
            request,
          })
          if (!this.signedKeyIds.has(apiKey)) return id
          try {
            await this.store.clearProviderKeyFailure(this.signedKeyIds.get(apiKey)!, provider.id, model)
          } catch {
            // Same rule as above: a key that answered answered, whatever the bookkeeping did about it.
          }
          return id
        })()
      },
    }
  }

  /**
   * Keeps this turn's claim on the conversation alive, and answers whether the claim is still its own.
   *
   * Renewal and ownership have to be one statement, because asked separately they gave the wrong answer in
   * both directions: a turn whose lease had aged out read its own expired row as "not running" and filed a
   * finished answer as stopped, while a turn whose lease a second run had taken read that run's fresh row
   * as permission and kept streaming into the same conversation. A turn with no token is running under a
   * claim its caller kept, so it can only ask whether somebody is live.
   */
  async holdLease(conversationId: string): Promise<boolean> {
    const draft = this.leaseDraft
    const now = Date.now()
    const held = this.runToken === null
      ? await this.store.renewRun(conversationId, undefined, now, draft).then(() => this.store.isRunning(conversationId))
      : await this.store.touchRun(conversationId, this.runToken, now, draft)
    this.lastLeaseWriteAt = now
    this.lastLeaseDraft = draft ?? ''
    return held
  }

  /** Charges one or more model calls against the reader's daily ceiling, refusing when it is spent. */
  async reserve(
    count: number,
    maxPerDay: number,
    keyRef?: { providerId: string, providerLabel: string },
    modelLabel = '',
  ): Promise<boolean> {
    // The ceiling is enforced by the statement that spends it: two turns that start in the same instant
    // used to both read a number with room left and both charge it.
    return this.store.reserveRequests(count, maxPerDay, modelLabel, keyRef)
  }

  async summarize(
    conversationId: string,
    previous: string | null,
    overflow: HistoryEntry[],
  ): Promise<{ upto: number, uptoId?: string, summary: string } | null> {
    const resolved = await loadModelAndProvider(this.store, this.settings)
    if (!resolved.model || !resolved.provider) return null
    const call = modelEndpoint(resolved.model, resolved.provider)
    const transcript = overflow
      .map((entry) => `${entry.role === 'user' ? 'Reader' : 'Assistant'}: ${entry.content.slice(0, 1500)}`)
      .join('\n')
    const signal = AbortSignal.timeout(SUMMARIZE_DEADLINE_MS)
    let text = ''
    try {
      if (!(await this.reserve(1, this.settings.limits.maxRequestsPerDay))) return null
      for await (const event of streamUpstream(call.protocol, {
        baseUrl: call.baseUrl,
        apiKey: await this.signKey(resolved.provider, resolved.model.model),
        model: resolved.model.model,
        system: promptCatalog(this.settings.language).summarizer_system,
        turns: [{ role: 'user', content: summarizerPrompt(this.settings.language, previous, transcript) }],
        tools: [],
        maxOutputTokens: 400,
        temperature: 0.2,
        // A summary is arithmetic on text, not a question: thinking only costs the reader's budget.
        reasoning: 'off',
        reasoningDialect: call.reasoningDialect,
        retry: this.retryFor(resolved.provider, resolved.model.model),
        signal,
      })) {
        if (event.type === 'text') text += event.delta
      }
    } catch (error) {
      // Best-effort only in the sense that the turn can still be answered without it — the conversation is
      // not, and the caller is what tells the reader. `null` is the signal that no roll-up was written,
      // and the log line is for whoever operates the deployment, not for the reader.
      console.warn('[inkstone] assistant summarization skipped:', error instanceof Error ? error.name : error)
      return null
    }
    const summary = text.trim().slice(0, 2000)
    if (!summary) return null
    const last = overflow.at(-1)
    if (!last) return null
    await this.store.setSummary(conversationId, summary, last.createdAt)
    // The row the roll-up ends on travels back with its time: two turns can share a millisecond, and the
    // one that came after must not be folded away with the history above it.
    return { upto: last.createdAt, ...(last.id ? { uptoId: last.id } : {}), summary }
  }

  /**
   * Name a fresh conversation and propose its follow-ups, in one cheap call to the model that just answered.
   *
   * The reader asked for a title written by the model rather than a truncation of their first line, and for
   * three questions to ask next. Both come out of the same reading of the same exchange, so they are asked
   * for together — one request, one bill — on the same model, the same provider and a key signed from that
   * provider's own ring. It runs after the answer is already filed and already on the reader's screen, so
   * everything here is strictly best-effort: a call that has no budget left, times out, is refused, or hands
   * back something that is not JSON leaves the derived title standing and the answer showing no suggestions,
   * and says so by yielding nothing rather than by renaming to a name the model never gave — a failure here
   * is reported by the absence of a change, not by a wrong one that looks like it worked.
   *
   * The tokens are metered — charged to the day's totals under the same model label and key as the turn, so
   * the reader is never quietly burned for free — but they are deliberately NOT written into the turn's own
   * `chat_messages` usage row, and never into the `usage` frame already sent: the naming pass is a separate
   * act of reading, not part of the price of the answer. Returns what the pass landed — the new title when it
   * wrote one, and the follow-ups when it offered any — or null when it landed nothing at all. The two halves
   * travel independently, because a thread the reader already renamed is still a thread whose first answer can
   * be followed up on.
   */
  async nameThreadAndSuggest(args: {
    conversationId: string
    messageId: string
    question: string
    answer: string
    /** The model that answered the turn; the extra call travels on the same one and the same bill. */
    modelId: string
    /** Whether this turn made the conversation, and therefore whether it may name it. */
    wantTitle: boolean
    derivedTitle: string
    signal: AbortSignal
  }): Promise<{ title: string | null, suggestions: string[] } | null> {
    const { system, user } = namingPrompt(this.settings.language, args.question, args.answer)
    const titleSystem = this.settings.titlePrompt.trim() || system
    let text: string
    try {
      // Budget, key, deadline and metering are the one-shot path's job. A call with no request left on
      // the day's ceiling, or one the provider refuses, yields nothing and leaves the derived title
      // standing — the answer is already filed, so this is the honest failure for a nicety.
      const answer = await runOneShot(this.store, this.settings, {
        modelId: this.settings.namingModelId ?? args.modelId,
        system: titleSystem,
        user,
        maxOutputTokens: NAMING_MAX_OUTPUT_TOKENS,
        temperature: 0,
        timeoutMs: NAMING_DEADLINE_MS,
        structured: true,
        signal: args.signal,
      })
      text = answer.text
    } catch (error) {
      console.warn('[inkstone] assistant naming skipped:', error instanceof OneShotError ? error.kind : error instanceof Error ? error.name : error)
      return null
    }
    const parsed = parseNaming(text)
    if (!parsed) return null
    // Suggestions attach to the answer that earned them, independent of the title: a thread the reader
    // already renamed still gets follow-ups on its first answer, and an empty list writes nothing.
    if (parsed.suggestions.length) await this.store.setMessageSuggestions(args.messageId, parsed.suggestions)
    // A later turn's answer gets its follow-ups and nothing else: the title belongs to whoever made the
    // thread, and renaming a thread the reader has been reading for ten turns would move the row under them.
    if (!args.wantTitle || !parsed.title || parsed.title === args.derivedTitle) return { title: null, suggestions: parsed.suggestions }
    // Do not step on a title the reader chose: rename only while the row still holds the value this turn
    // derived. Re-read from the table rather than trusting the in-memory `conversation` — a second tab, a
    // restore, or a hand edit between the create above and now is exactly the case this check exists for,
    // and it is what makes "the reader renamed it" the one outcome that survives the race. If the current
    // title is anything other than the derived one, the reader owns it and it stays.
    const current = await this.store.getConversation(args.conversationId)
    if (!current || current.title !== args.derivedTitle) return { title: null, suggestions: parsed.suggestions }
    await this.store.renameConversation(args.conversationId, parsed.title)
    return { title: parsed.title, suggestions: parsed.suggestions }
  }

  /**
   * Which model answers this turn.
   *
   * A model named on the request answers it and nothing else is consulted — not the reader's standing pick
   * and not the router, both of which would answer a different question than the one asked. The chain of
   * spares behind it is read off that model (`modelChain`), so the per-turn choice brings its own provider
   * rules and its own key ring rather than jumping to the account default.
   *
   * Otherwise the reader's own model unless they asked the assistant to choose. A turn carrying files is
   * never routed: which model can read a picture is a property of the model, and the attachment rows would
   * have to be read before the model is known to decide — so the reader's choice stays the safe answer.
   */
  async resolveModel(input: TurnInput) {
    if (this.turnModelId) return loadModelAndProvider(this.store, this.settings, this.turnModelId)
    // The thread's own choice is the narrowest standing rule, so it is read before the Agent's. A model
    // deleted since answers exactly like a deleted Agent model: the next rule answers, rather than the
    // turn failing over a pointer the settings screen already shows as broken.
    if (this.conversationSettings.modelId) {
      const chosen = await loadModelAndProvider(this.store, this.settings, this.conversationSettings.modelId)
      if (chosen.model && chosen.provider) return chosen
    }
    // The Agent's own model is the standing choice for every conversation filed under it. A model the
    // reader deleted since is not a reason to refuse the turn: the account default answers instead, and
    // the settings screen still shows the broken pointer that can be fixed.
    const project = await this.project()
    if (project?.modelId) {
      const chosen = await loadModelAndProvider(this.store, this.settings, project.modelId)
      if (chosen.model && chosen.provider) return chosen
    }
    if (!this.settings.autoRoute) return loadModelAndProvider(this.store, this.settings)
    if ((input.attachments?.length ?? 0) > 0) return loadModelAndProvider(this.store, this.settings)
    const models = await this.store.listModels()
    const picked = pickModelForTurn(models, {
      estimatedTokens: estimateTokens(input.message),
      needsTools: (input.tools?.length ?? 0) > 0 || input.webSearch === true,
    })
    return loadModelAndProvider(this.store, this.settings, picked?.id ?? null)
  }
}
