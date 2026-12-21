
import type { AssistantSettings } from '@shared/assistant'
import type { AssistantStore } from './store'
import { ALL_TOOLS } from './tools'
import { ToolError } from './tool-contract'
import type { ResolvedCall } from './assistant-runner-types'

export * from './assistant-runner-config'
export * from './assistant-runner-types'
export * from './assistant-runner-helpers'

import { AssistantRunnerSubagents } from './assistant-runner-subagents'

export class AssistantRunner extends AssistantRunnerSubagents {

  /**
   * Whether this step goes out with no tools at all, the one place that question is answered.
   *
   * Two levers mean the same thing here and are ORed rather than threaded separately: the turn's own
   * switch, and the model's standing `noTools` column. Both go through the door `supportsTools` already
   * uses — nothing is offered, and a call the model invents anyway is refused rather than run — because a
   * second mechanism would be a second place where a tool leaks out on a turn that said it must not.
   */
  toolsRefused(entry: ResolvedCall): boolean {
    return this.turnNoTools || entry.model.noTools === true
  }

  get store(): AssistantStore {
    return this.deps.store
  }

  get settings(): AssistantSettings {
    return this.deps.settings
  }

  async runSubagent(
    input: { description: string, prompt: string, modelId?: string | null },
    parentConversationId: string,
    existingTaskId?: string,
  ): Promise<{ text: string, toolCalls: number, tokens: number }> {
    const taskId = existingTaskId ?? await this.store.createSubagentTask({
      parentConversationId,
      parentMessageId: null,
      callId: null,
      description: input.description.slice(0, 200),
      prompt: input.prompt.slice(0, 8_000),
      modelId: input.modelId ?? this.settings.subagentModelId,
    })
    // The child is read-only and unwatched: a write or a deletion would need a card no one is looking at,
    // and asking the reader a question from inside a tool call has no surface either.
    const allowedTools = ALL_TOOLS
      .filter((definition) => definition.permission === 'read' && definition.name !== 'ask_user_question' && definition.name !== 'delegate_subagent')
      .map((definition) => definition.name)
    const childSettings: AssistantSettings = {
      ...this.settings,
      subagentEnabled: false,
      toolModes: { ...this.settings.toolModes, read: 'auto' },
      limits: {
        ...this.settings.limits,
        maxToolCalls: Math.min(this.settings.limits.maxToolCalls, 8),
        maxAgentSteps: Math.min(this.settings.limits.maxAgentSteps, 12),
      },
    }
    const child = new AssistantRunner({ ...this.deps, settings: childSettings, runToken: undefined })
    const controller = new AbortController()
    const onAbort = () => controller.abort(this.turnSignal?.reason)
    this.turnSignal?.addEventListener('abort', onAbort, { once: true })
    let text = ''
    let error: string | null = null
    let tokens = 0
    let childConversationId: string | null = null
    const toolIds = new Set<string>()
    try {
      for await (const event of child.chat({
        message: input.prompt,
        modelId: input.modelId ?? this.settings.subagentModelId,
        ephemeral: true,
        origin: 'subagent',
        signal: controller.signal,
        subagent: true,
        allowedTools,
      })) {
        if (event.type === 'start' && event.conversationId) childConversationId = event.conversationId
        if (event.type === 'text') text += event.delta ?? ''
        if (event.type === 'tool' && event.tool) toolIds.add(event.tool.id)
        if (event.type === 'usage' && event.usage) tokens = event.usage.inputTokens + event.usage.outputTokens
        if (event.type === 'error') error = event.message ?? 'The sub-agent failed.'
        if (event.type === 'done' && event.finalMessage?.status === 'complete' && event.finalMessage.content) text = event.finalMessage.content
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : 'The sub-agent failed.'
    } finally {
      this.turnSignal?.removeEventListener('abort', onAbort)
      await this.store.finishSubagentTask(taskId, {
        status: error ? (controller.signal.aborted ? 'cancelled' : 'error') : 'success',
        result: error ? null : text.slice(0, 20_000),
        error,
        toolCalls: toolIds.size,
        tokens,
      })
      if (childConversationId) {
        await this.store.releaseRun(childConversationId)
        await this.store.deleteConversation(childConversationId)
      }
    }
    if (error) throw new ToolError(controller.signal.aborted ? 'The reader stopped the turn before the sub-agent finished.' : error)
    return { text: text.slice(0, 20_000), toolCalls: toolIds.size, tokens }
  }
}
