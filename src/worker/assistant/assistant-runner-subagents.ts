
import type { AssistantMessage } from '@shared/assistant'
import { MAX_CHAT_ATTACHMENTS, MAX_TURN_SCOPES, type AssistantTurnScope } from '@shared/assistant'
import { memoryTokenBudget } from '@shared/assistant-memory'
import { buildPromptParts, offlineAnswer } from '@shared/assistant-prompt'
import { describeLocalTime } from '@shared/assistant-time'
import { ApiError } from '../lib/errors'
import { parametersSchema, ToolExecutor } from './tools'
import { type ModelTurn, type ToolCallRecord } from './upstream'
import { loadModelAndProvider, modelEndpoint } from './model-config'
import type { ResolvedCall } from './assistant-runner-types'
import { AssistantRunnerContext } from './assistant-runner-context'
export abstract class AssistantRunnerSubagents extends AssistantRunnerContext {

  /** Starts a child that outlives the turn; the task row is what the reader can find afterwards. */
  async startAsyncSubagent(
    input: { description: string, prompt: string, modelId?: string | null },
    parentConversationId: string,
  ): Promise<{ taskId: string, status: 'running' }> {
    const taskId = await this.store.createSubagentTask({
      parentConversationId,
      parentMessageId: null,
      callId: null,
      description: input.description.slice(0, 200),
      prompt: input.prompt.slice(0, 8_000),
      modelId: input.modelId ?? this.settings.subagentModelId,
    })
    if (this.deps.env.SUBAGENT) {
      try {
        const stub = this.deps.env.SUBAGENT.get(this.deps.env.SUBAGENT.idFromName(taskId))
        const started = await stub.fetch('https://subagent/start', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            userId: this.store.userId,
            taskId,
            description: input.description,
            prompt: input.prompt,
            modelId: input.modelId ?? this.settings.subagentModelId,
            parentConversationId,
            origin: this.deps.origin,
          }),
        })
        if (!started.ok) {
          // A refusal is not an acceptance: a non-2xx answer must not leave the task row saying "running"
          // with nobody running it. The error body names the reason, and the fallback below finalizes the
          // row with the in-isolate run instead of leaving it behind.
          const reason = (await started.text().catch(() => '')).trim().slice(0, 200)
          throw new Error(`the sub-agent object refused the job (HTTP ${started.status})${reason ? `: ${reason}` : ''}`)
        }
        return { taskId, status: 'running' }
      } catch (error) {
        // The object could not be reached or refused the job; the in-isolate fallback below still gives the
        // task one run and writes its final status to the row either way.
        console.warn('[inkstone] sub-agent start fell back to the in-isolate run:', error instanceof Error ? error.message : String(error))
      }
    }
    const work = (async () => {
      try {
        const result = await this.runSubagent(input, parentConversationId, taskId)
        await this.store.createNotification({ title: input.description.slice(0, 200), body: result.text.slice(0, 1_000) || 'The sub-agent finished without an answer.' })
      } catch (error) {
        await this.store.createNotification({ title: input.description.slice(0, 200), body: error instanceof Error ? error.message : 'The sub-agent failed.' })
      }
    })()
    if (this.deps.executionCtx?.waitUntil) this.deps.executionCtx.waitUntil(work)
    else void work
    return { taskId, status: 'running' }
  }

  /**
   * A scheduled routine: no conversation, read-only tools, and a reply that becomes a notification.
   *
   * The reader is not watching, so nothing here may write. That is enforced by the executor's mode
   * rather than by the prompt, because a routine that has drifted is exactly the case where a model
   * reaches for a write tool.
   *
   * `options.tools` narrows that further for a run whose prompt is built from untrusted text. `'none'`
   * leaves the request with an empty tool list, and a list is the only set this run may reach — both
   * are enforced where tools are offered, so a prompt asking the model to fetch something cannot turn
   * into a call.
   */
  async runScheduledPrompt(
    prompt: string,
    signal: AbortSignal,
    options: { tools?: readonly string[] | 'none' } = {},
  ): Promise<string> {
    this.turnSignal = signal
    const resolved = await loadModelAndProvider(this.store, this.settings)
    if (!resolved.model || !resolved.provider) throw ApiError.badRequest('No model is configured for the assistant.')
    const limits = this.settings.limits
    if (!(await this.reserve(1, limits.maxRequestsPerDay))) {
      throw ApiError.conflict('The daily assistant request limit was reached.')
    }
    const selected = await this.recallMemories(prompt)
    const parts = buildPromptParts({
      agentName: this.settings.agentName,
      language: this.settings.language,
      timezone: this.settings.timezone,
      localTime: describeLocalTime(new Date(), this.settings.timezone),
      autoMemory: false,
      memories: this.memoryHistory.promptMemories(selected, memoryTokenBudget(limits.maxContextTokens)),
      noteScope: this.settings.noteScope,
      noteScopeLabels: await this.scopeLabels(),
      scheduled: true,
    })
    // The same split a live turn uses: the standing instructions are the cached head, and the clock and
    // memories ride on the run's own message.
    const system = parts.system
    const context = await this.toolContext()
    // `'none'` is expressed as both an empty allowance and an empty whitelist: the first keeps the
    // request's tool array empty, the second stops a tool looked up by name from being run anyway.
    const toolsDisabled = options.tools === 'none'
    const allowedTools: readonly string[] | undefined = toolsDisabled
      ? []
      : options.tools === 'none'
        ? undefined
        : options.tools
    const executor = new ToolExecutor(
      allowedTools ? { ...context, allowedTools } : context,
      { maxToolCalls: toolsDisabled ? 0 : Math.min(limits.maxToolCalls, 4) },
    )
    const schemas = executor.available().map((definition) => ({
      name: definition.name,
      description: definition.description,
      parameters: parametersSchema(definition.fields),
    }))
    const turns: ModelTurn[] = [{ role: 'user', content: [prompt, parts.turnContext].filter(Boolean).join('\n\n') }]
    // A routine runs unwatched, so a model the vendor has retired or a service that is down would fail it
    // silently. It walks the same fallback chain a turn does, for the same reason.
    const primary: ResolvedCall = {
      model: resolved.model,
      provider: resolved.provider,
      call: modelEndpoint(resolved.model, resolved.provider),
    }
    const chain = await this.modelChain(primary)
    const served = { current: primary }
    const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
    let text = ''
    let steps = 0
    for (;;) {
      steps++
      const calls: ToolCallRecord[] = []
      for await (const event of this.stepWithFailover(steps === 1 ? chain : [served.current], served, (entry, apiKey, attemptSignal) => ({
        baseUrl: entry.call.baseUrl,
        apiKey,
        model: entry.model.model,
        system,
        turns,
        tools: schemas,
        maxOutputTokens: Math.min(limits.maxOutputTokens, 800),
        temperature: this.settings.temperature,
        reasoning: entry.model.reasoning,
        reasoningDialect: entry.call.reasoningDialect,
        retry: this.retryFor(entry.provider, entry.model.model),
        signal: attemptSignal,
      }), calls, usage)) {
        if (event.type === 'text') text += event.delta ?? ''
      }
      if (!calls.length) break
      for (const call of calls) {
        try {
          call.result = JSON.stringify(await executor.execute(call.name, call.args, call.id) ?? null)
          call.error = false
        } catch (error) {
          executor.recordFailure(call.name)
          call.result = JSON.stringify({ error: error instanceof Error ? error.message : 'failed' })
          call.error = true
        }
      }
      turns.push({ role: 'assistant', content: text, calls })
      text = ''
      if (steps >= Math.min(limits.maxAgentSteps, 3) || executor.budgetExhausted()) break
    }
    await this.store.incrementUsage({ toolCalls: executor.callCount, scheduledRuns: 1, ...usage })
    return text.trim() || '(no output)'
  }

  /**
   * Offline mode: an answer that costs nothing.
   *
   * It exists so the whole surface — conversations, tools, the settings screen — can be exercised
   * before a key is configured, and it says plainly that no model was called rather than pretending.
   */
  async offlineTurn(
    conversationId: string,
    content: string,
    scopes: AssistantTurnScope[] = [],
    attachments: readonly string[] = [],
  ): Promise<AssistantMessage> {
    const attached = attachments.slice(0, MAX_CHAT_ATTACHMENTS)
    await this.store.addMessage({
      conversationId,
      role: 'user',
      content,
      ...(attached.length ? { attachments: attached } : {}),
      ...(scopes.length ? { scopes: scopes.slice(0, MAX_TURN_SCOPES) } : {}),
    })
    return await this.store.addMessage({
      conversationId,
      role: 'assistant',
      content: offlineAnswer(this.settings.language, `> ${content.slice(0, 400)}`),
    })
  }
}
