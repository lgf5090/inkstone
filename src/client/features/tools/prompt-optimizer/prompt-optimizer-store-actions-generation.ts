
import { applyVariables, missingVariables } from '@shared/tools/prompt-optimizer/variables'
import type { EvaluateRequest, OptimizeRequest } from '@shared/tools/prompt-optimizer/schemas'
import { promptOptimizerApi } from './api'
import { t, translateApiError } from '../../../lib/i18n'
import { conversationTestMessages, errorText, isConversationWorkspace, messagesWithOriginalSnapshot, toast } from './prompt-optimizer-store-support'
import type { TestGroup } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

let optimizeAbort: AbortController | null = null
let activeAbort: AbortController | null = null
let optimizeSequence = 0
const STREAM_FLUSH_MS = 50

export function createPromptOptimizerGenerationActions(ctx: PromptOptimizerActionContext): Pick<PromptOptimizerState, 'optimize' | 'stop' | 'analyze' | 'iterate' | 'runTest' | 'evaluate' | 'rewrite' | 'useVersion' | 'loadChain'> {
  const { set, get, patchDraft } = ctx
  return {
    optimize: async (stream) => {
      const state = get()
      const workspace = state.workspace
      const draft = state.drafts[workspace]
      const selectedContent = isConversationWorkspace(workspace) && draft.selectedMessageId
        ? draft.messages.find((message) => message.id === draft.selectedMessageId)?.content ?? ''
        : ''
      const prompt = selectedContent || draft.prompt
      if (!prompt.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'prompt'), 'warning')
        return
      }
      const variables = Object.fromEntries(state.variables.map((variable) => [variable.name, variable.value]))
      const missing = missingVariables(prompt, variables)
      if (missing.length) toast(t('tools.prompt_optimizer.variables.missing').replace('{names}', missing.join(', ')), 'warning')
      // Defined variables become their real values in the text the model reads; an undefined
      // placeholder stays literal so the reader can see what is still missing.
      const replacedPrompt = applyVariables(prompt, variables)
      const request: OptimizeRequest = {
        workspace,
        prompt: replacedPrompt,
        ...(draft.templateId ? { templateId: draft.templateId } : {}),
        ...(draft.modelId ? { modelId: draft.modelId } : {}),
        messages: draft.messages.map((message) => ({ ...message, content: applyVariables(message.content, variables) })),
        selectedMessageId: draft.selectedMessageId,
        ...(draft.label?.trim() ? { label: draft.label.trim() } : {}),
        tools: draft.tools,
        images: draft.imageIds.map((id) => ({ id })),
        variables,
      }
      optimizeAbort?.abort()
      optimizeAbort = null
      const runId = ++optimizeSequence
      set({ busy: 'optimize', streaming: stream })
      if (stream) {
        const controller = new AbortController()
        optimizeAbort = controller
        let text = ''
        let reasoning = ''
        let flushTimer: ReturnType<typeof setTimeout> | null = null
        const flush = () => {
          if (flushTimer) {
            clearTimeout(flushTimer)
            flushTimer = null
          }
          if (runId !== optimizeSequence) return
          patchDraft(workspace, { optimized: text, reasoning })
        }
        const scheduleFlush = () => {
          if (flushTimer || runId !== optimizeSequence) return
          flushTimer = setTimeout(flush, STREAM_FLUSH_MS)
        }
        const reset = () => {
          if (flushTimer) {
            clearTimeout(flushTimer)
            flushTimer = null
          }
          if (runId !== optimizeSequence) return
          if (optimizeAbort === controller) optimizeAbort = null
          set({ busy: null, streaming: false })
        }
        try {
          await promptOptimizerApi.optimizeStream(request, {
            onText: (delta) => {
              if (runId !== optimizeSequence) return
              text += delta
              scheduleFlush()
            },
            onReasoning: (delta) => {
              if (runId !== optimizeSequence) return
              reasoning += delta
              scheduleFlush()
            },
            onDone: (payload) => {
              if (runId !== optimizeSequence) return
              if (flushTimer) {
                clearTimeout(flushTimer)
                flushTimer = null
              }
              patchDraft(workspace, {
                optimized: payload.text,
                reasoning: reasoning.trim() || payload.record.reasoning || '',
                chainId: payload.record.chainId,
                versions: [payload.record],
                currentVersionId: payload.record.id,
                evaluation: null,
                usage: payload.usage,
                messages: messagesWithOriginalSnapshot(workspace, get().drafts[workspace]),
              })
              if (optimizeAbort === controller) optimizeAbort = null
              set({ busy: null, streaming: false })
              toast(t('tools.prompt_optimizer.workspace.optimize_done'), 'success')
              void get().refreshStats()
            },
            onError: (message, code) => {
              if (runId !== optimizeSequence) return
              flush()
              reset()
              toast(code ? translateApiError(code, message) : message, 'error')
            },
          }, controller.signal)
        } catch (error) {
          if (runId === optimizeSequence) flush()
          if (!controller.signal.aborted && runId === optimizeSequence) toast(errorText(error), 'error')
        } finally {
          reset()
        }
        return
      }
      try {
        const result = await promptOptimizerApi.optimize(request)
        if (runId !== optimizeSequence) return
        patchDraft(workspace, {
          optimized: result.text,
          reasoning: result.record.reasoning ?? '',
          chainId: result.record.chainId,
          versions: [result.record],
          currentVersionId: result.record.id,
          evaluation: null,
          usage: result.usage,
          messages: messagesWithOriginalSnapshot(workspace, get().drafts[workspace]),
        })
        toast(t('tools.prompt_optimizer.workspace.optimize_done'), 'success')
        void get().refreshStats()
      } catch (error) {
        if (runId === optimizeSequence) toast(errorText(error), 'error')
      } finally {
        if (runId === optimizeSequence) set({ busy: null, streaming: false })
      }
    },
    stop: () => {
      optimizeSequence += 1
      const controller = optimizeAbort
      optimizeAbort = null
      controller?.abort()
      activeAbort?.abort()
      activeAbort = null
      set({ busy: null, streaming: false })
    },
    analyze: async () => {
      const state = get()
      const draft = state.drafts[state.workspace]
      if (!draft.prompt.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'prompt'), 'warning')
        return
      }
      set({ busy: 'analyze' })
      try {
        const result = await promptOptimizerApi.analyze({
          workspace: state.workspace,
          prompt: draft.prompt,
          ...(draft.modelId ? { modelId: draft.modelId } : {}),
          ...(draft.templateId ? { templateId: draft.templateId } : {}),
        })
        patchDraft(state.workspace, { analysis: result.text })
        toast(t('tools.prompt_optimizer.workspace.analysis'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
        set({ busy: null })
      }
    },
    iterate: async () => {
      const state = get()
      const draft = state.drafts[state.workspace]
      if (!draft.optimized.trim() || !draft.chainId) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'iterate'), 'warning')
        return
      }
      if (!draft.iterateInput.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'iterate'), 'warning')
        return
      }
      set({ busy: 'iterate' })
      const controller = new AbortController()
      activeAbort = controller
      const variables = Object.fromEntries(state.variables.map((variable) => [variable.name, variable.value]))
      const missing = missingVariables(`${draft.optimized}\n${draft.iterateInput}`, variables)
      if (missing.length) toast(t('tools.prompt_optimizer.variables.missing').replace('{names}', missing.join(', ')), 'warning')
      try {
        const result = await promptOptimizerApi.iterate({
          chainId: draft.chainId,
          lastOptimizedPrompt: applyVariables(draft.optimized, variables),
          iterateInput: applyVariables(draft.iterateInput, variables),
          workspace: state.workspace,
          ...(draft.templateId ? { templateId: draft.templateId } : {}),
          ...(draft.modelId ? { modelId: draft.modelId } : {}),
        })
        patchDraft(state.workspace, {
          optimized: result.text,
          reasoning: result.record.reasoning ?? '',
          versions: [...draft.versions, result.record],
          currentVersionId: result.record.id,
          evaluation: null,
          iterateInput: '',
          usage: result.usage,
        })
        toast(t('tools.prompt_optimizer.workspace.iterate_done'), 'success')
        void get().refreshStats()
      } catch (error) {
        if (!controller.signal.aborted) toast(errorText(error), 'error')
      } finally {
        if (activeAbort === controller) activeAbort = null
        set({ busy: null })
      }
    },
    runTest: async (groupIds) => {
      const state = get()
      const draft = state.drafts[state.workspace]
      if (!draft.optimized.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'test'), 'warning')
        return
      }
      const targets = draft.testGroups.filter((group) => !groupIds || groupIds.includes(group.id))
      if (!targets.length) return
      if (isConversationWorkspace(state.workspace) && !draft.selectedMessageId) {
        toast(t('tools.prompt_optimizer.test.select_message'), 'warning')
        return
      }
      set({ busy: 'test' })
      const controller = new AbortController()
      activeAbort = controller
      const variables = Object.fromEntries(state.variables.map((variable) => [variable.name, variable.value]))
      try {
        const results: TestGroup[] = []
        for (const group of targets) {
          try {
            if (isConversationWorkspace(state.workspace)) {
              const result = await promptOptimizerApi.testConversation({
                messages: conversationTestMessages(draft, group.variant),
                variables,
                ...(draft.tools.length ? { tools: draft.tools } : {}),
                ...(group.modelId || draft.modelId ? { modelId: group.modelId || draft.modelId } : {}),
              }, controller.signal)
              results.push({ ...group, output: result.text, reasoning: result.reasoning, toolCalls: result.toolCalls, status: 'done' })
            } else {
              const groupPrompt = group.variant === 'baseline' ? draft.prompt : draft.optimized
              const result = await promptOptimizerApi.test({
                workspace: state.workspace,
                system: state.workspace === 'basic_system' ? applyVariables(groupPrompt, variables) : '',
                user: group.input || (state.workspace === 'basic_system' ? '' : applyVariables(groupPrompt, variables)),
                ...(group.modelId || draft.modelId ? { modelId: group.modelId || draft.modelId } : {}),
                ...(draft.tools.length ? { tools: draft.tools } : {}),
                ...(draft.imageIds.length ? { images: draft.imageIds.map((id) => ({ id })) } : {}),
              }, controller.signal)
              results.push({ ...group, output: result.text, reasoning: result.reasoning, toolCalls: result.toolCalls, status: 'done' })
            }
          } catch (error) {
            if (controller.signal.aborted) break
            results.push({ ...group, output: errorText(error), reasoning: '', toolCalls: [], status: 'failed' })
          }
        }
        if (controller.signal.aborted) return
        const primary = results.find((group) => group.variant === 'candidate' && group.status === 'done')
          ?? results.find((group) => group.status === 'done')
          ?? results[0]
        patchDraft(state.workspace, {
          testGroups: draft.testGroups.map((group) => results.find((result) => result.id === group.id) ?? group),
          testOutput: primary?.output ?? draft.testOutput,
          testReasoning: primary?.reasoning ?? draft.testReasoning,
        })
        toast(t('tools.prompt_optimizer.workspace.test_done'), 'success')
      } catch (error) {
        if (!controller.signal.aborted) toast(errorText(error), 'error')
      } finally {
        if (activeAbort === controller) activeAbort = null
        set({ busy: null })
      }
    },
    evaluate: async (type, metrics, metricsOnly) => {
      const state = get()
      const draft = state.drafts[state.workspace]
      if (!draft.optimized.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'evaluate'), 'warning')
        return
      }
      if (type === 'compare' && draft.testGroups.filter((group) => group.output.trim()).length < 2) {
        toast(t('tools.prompt_optimizer.evaluation.compare_hint'), 'warning')
        return
      }
      set({ busy: 'evaluate' })
      const controller = new AbortController()
      activeAbort = controller
      try {
        const compare = type === 'compare' || type === 'structured'
          ? draft.testGroups.filter((group) => group.output.trim()).map((group, index) => ({
              label: t('tools.prompt_optimizer.workspace.test_label').replace('{index}', String(index + 1)),
              prompt: group.variant === 'baseline' ? draft.prompt : draft.optimized,
              input: group.input,
              variant: group.variant,
              output: group.output,
              modelLabel: group.modelId || draft.modelId,
            }))
          : undefined
        // The result/evaluation fallback follows the candidate run, not whichever group happens to be
        // first in the list (the default first group is the baseline).
        const primary = draft.testGroups.find((group) => group.variant === 'candidate' && group.output.trim())
          ?? draft.testGroups.find((group) => group.output.trim())
          ?? draft.testGroups[0]
        const body: EvaluateRequest = {
          workspace: state.workspace,
          type,
          originalPrompt: draft.prompt,
          optimizedPrompt: draft.optimized,
          testInput: primary?.input ?? '',
          testOutput: primary?.output ?? draft.testOutput,
          focus: draft.focus,
          ...(compare?.length ? { compare } : {}),
          ...(metrics?.length ? { metrics, metricsOnly: Boolean(metricsOnly) } : {}),
        }
        const result = await promptOptimizerApi.evaluate(body, controller.signal)
        if (controller.signal.aborted) return
        patchDraft(state.workspace, { evaluation: result })
        toast(
          result.score === null
            ? t('tools.prompt_optimizer.evaluation.done')
            : t('tools.prompt_optimizer.evaluation.result_score').replace('{score}', String(result.score)),
          'success',
        )
      } catch (error) {
        if (!controller.signal.aborted) toast(errorText(error), 'error')
      } finally {
        if (activeAbort === controller) activeAbort = null
        set({ busy: null })
      }
    },
    rewrite: async () => {
      const state = get()
      const draft = state.drafts[state.workspace]
      const evaluation = draft.evaluation
      if (!draft.optimized.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'prompt'), 'warning')
        return
      }
      if (!evaluation?.raw) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'evaluate'), 'warning')
        return
      }
      set({ busy: 'rewrite' })
      const controller = new AbortController()
      activeAbort = controller
      try {
        const result = await promptOptimizerApi.rewrite({
          workspace: state.workspace,
          originalPrompt: draft.prompt,
          optimizedPrompt: draft.optimized,
          feedback: evaluation.raw,
          ...(draft.chainId ? { chainId: draft.chainId } : {}),
        }, controller.signal)
        if (controller.signal.aborted) return
        const latest = get().drafts[state.workspace] ?? draft
        const versions = result.record && !latest.versions.some((record) => record.id === result.record!.id)
          ? [...latest.versions, result.record]
          : latest.versions
        patchDraft(state.workspace, {
          optimized: result.text,
          versions,
          ...(result.record ? { currentVersionId: result.record.id } : {}),
          ...(result.usage ? { usage: result.usage } : {}),
          evaluation: null,
        })
        toast(t('tools.prompt_optimizer.workspace.rewrite'), 'success')
        void get().refreshStats()
      } catch (error) {
        if (!controller.signal.aborted) toast(errorText(error), 'error')
      } finally {
        if (activeAbort === controller) activeAbort = null
        set({ busy: null })
      }
    },
    useVersion: (record) => {
      patchDraft(get().workspace, {
        optimized: record.optimizedPrompt,
        reasoning: record.reasoning,
        currentVersionId: record.id,
        evaluation: null,
      })
    },
    loadChain: (chain) => {
      const workspace = chain.currentRecord.workspace
      void get().setWorkspace(workspace, {
        prompt: chain.rootRecord.originalPrompt,
        optimized: chain.currentRecord.optimizedPrompt,
        reasoning: chain.currentRecord.reasoning,
        chainId: chain.chainId,
        versions: chain.versions,
        currentVersionId: chain.currentRecord.id,
        evaluation: null,
      })
    },
  }
}
