
import { applyVariables, missingVariables } from '@shared/tools/prompt-optimizer/variables'
import { promptOptimizerApi } from './api'
import { t } from '../../../lib/i18n'
import { conversationTestMessages, errorText, isConversationWorkspace, messagesWithOriginalSnapshot, toast } from './prompt-optimizer-store-support'
import type { TestGroup } from './prompt-optimizer-store-support'
import type { PromptOptimizerActionContext } from './prompt-optimizer-store-actions-context'
import type { PromptOptimizerState } from './store'

let optimizeAbort: AbortController | null = null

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
      const request = {
        workspace,
        prompt: replacedPrompt,
        ...(draft.templateId ? { templateId: draft.templateId } : {}),
        ...(draft.modelId ? { modelId: draft.modelId } : {}),
        messages: draft.messages.map((message) => ({ ...message, content: applyVariables(message.content, variables) })),
        selectedMessageId: draft.selectedMessageId,
        tools: draft.tools,
        images: draft.imageIds.map((id) => ({ id })),
        variables,
      }
      set({ busy: 'optimize', streaming: stream })
      if (stream) {
        const controller = new AbortController()
        optimizeAbort = controller
        let text = ''
        try {
          await promptOptimizerApi.optimizeStream(request as never, {
            onText: (delta) => {
              text += delta
              patchDraft(workspace, { optimized: text })
            },
            onDone: (payload) => {
              patchDraft(workspace, {
                optimized: payload.text,
                chainId: payload.record.chainId,
                versions: [payload.record],
                usage: payload.usage,
                messages: messagesWithOriginalSnapshot(workspace, get().drafts[workspace]),
              })
              set({ busy: null, streaming: false })
              toast(t('tools.prompt_optimizer.workspace.optimize_done'), 'success')
              void get().refreshStats()
            },
            onError: (message) => {
              set({ busy: null, streaming: false })
              toast(message, 'error')
            },
          }, controller.signal)
        } catch (error) {
          set({ busy: null, streaming: false })
          if (!controller.signal.aborted) toast(errorText(error), 'error')
        } finally {
          optimizeAbort = null
        }
        return
      }
      try {
        const result = await promptOptimizerApi.optimize(request as never)
        patchDraft(workspace, {
          optimized: result.text,
          chainId: result.record.chainId,
          versions: [result.record],
          usage: result.usage,
          messages: messagesWithOriginalSnapshot(workspace, get().drafts[workspace]),
        })
        toast(t('tools.prompt_optimizer.workspace.optimize_done'), 'success')
        void get().refreshStats()
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
        set({ busy: null, streaming: false })
      }
    },
    stop: () => {
      optimizeAbort?.abort()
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
          versions: [...draft.versions, result.record],
          iterateInput: '',
          usage: result.usage,
        })
        toast(t('tools.prompt_optimizer.workspace.iterate_done'), 'success')
        void get().refreshStats()
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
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
      set({ busy: 'test' })
      const variables = Object.fromEntries(state.variables.map((variable) => [variable.name, variable.value]))
      try {
        if (isConversationWorkspace(state.workspace)) {
          if (!draft.selectedMessageId) {
            toast(t('tools.prompt_optimizer.test.select_message'), 'warning')
            return
          }
          // Baseline and candidate are two runs of the same chain; only the selected message differs,
          // so this is the conversation equivalent of the two test groups a prompt workspace uses.
          const byVariant: Record<'baseline' | 'candidate', Awaited<ReturnType<typeof promptOptimizerApi.testConversation>> | null> = {
            baseline: null,
            candidate: null,
          }
          for (const variant of ['baseline', 'candidate'] as const) {
            try {
              byVariant[variant] = await promptOptimizerApi.testConversation({
                messages: conversationTestMessages(draft, variant),
                variables,
                ...(draft.tools.length ? { tools: draft.tools } : {}),
                ...(draft.modelId ? { modelId: draft.modelId } : {}),
              })
            } catch (error) {
              toast(`${t(variant === 'baseline' ? 'tools.prompt_optimizer.workspace.baseline' : 'tools.prompt_optimizer.workspace.candidate')}: ${errorText(error)}`, 'error')
            }
          }
          const groups = draft.testGroups.map((group) => {
            const result = byVariant[group.variant]
            return result
              ? { ...group, output: result.text, reasoning: result.reasoning, toolCalls: result.toolCalls, status: 'done' as const }
              : group
          })
          const primary = byVariant.candidate ?? byVariant.baseline
          patchDraft(state.workspace, {
            testGroups: groups,
            testOutput: primary?.text ?? draft.testOutput,
            testReasoning: primary?.reasoning ?? draft.testReasoning,
          })
        } else {
          const results: TestGroup[] = []
          for (const group of targets) {
            try {
              const groupPrompt = group.variant === 'baseline' ? draft.prompt : draft.optimized
              const result = await promptOptimizerApi.test({
                workspace: state.workspace,
                system: state.workspace === 'basic_system' ? applyVariables(groupPrompt, variables) : '',
                user: group.input || (state.workspace === 'basic_system' ? '' : applyVariables(groupPrompt, variables)),
                ...(group.modelId || draft.modelId ? { modelId: group.modelId || draft.modelId } : {}),
                tools: undefined,
              })
              results.push({ ...group, output: result.text, reasoning: result.reasoning, toolCalls: result.toolCalls, status: 'done' })
            } catch (error) {
              results.push({ ...group, output: errorText(error), reasoning: '', toolCalls: [], status: 'failed' })
            }
          }
          patchDraft(state.workspace, {
            testGroups: draft.testGroups.map((group) => results.find((result) => result.id === group.id) ?? group),
            testOutput: results[0]?.output ?? draft.testOutput,
            testReasoning: results[0]?.reasoning ?? draft.testReasoning,
          })
        }
        toast(t('tools.prompt_optimizer.workspace.test_done'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
        set({ busy: null })
      }
    },
    evaluate: async (type) => {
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
        const result = await promptOptimizerApi.evaluate({
          workspace: state.workspace,
          type,
          originalPrompt: draft.prompt,
          optimizedPrompt: draft.optimized,
          testInput: primary?.input ?? '',
          testOutput: primary?.output ?? draft.testOutput,
          focus: draft.focus,
          ...(draft.modelId ? { modelId: draft.modelId } : {}),
          ...(compare?.length ? { compare } : {}),
        } as never)
        set({ evaluations: result })
        toast(
          result.score === null
            ? t('tools.prompt_optimizer.evaluation.done')
            : t('tools.prompt_optimizer.evaluation.result_score').replace('{score}', String(result.score)),
          'success',
        )
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
        set({ busy: null })
      }
    },
    rewrite: async () => {
      const state = get()
      const draft = state.drafts[state.workspace]
      const evaluation = state.evaluations
      if (!draft.optimized.trim()) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'prompt'), 'warning')
        return
      }
      if (!evaluation?.raw) {
        toast(t('tools.prompt_optimizer.errors.bad_request').replace('{message}', 'evaluate'), 'warning')
        return
      }
      set({ busy: 'rewrite' })
      try {
        const result = await promptOptimizerApi.rewrite({
          workspace: state.workspace,
          originalPrompt: draft.prompt,
          optimizedPrompt: draft.optimized,
          feedback: evaluation.raw,
          ...(draft.modelId ? { modelId: draft.modelId } : {}),
        })
        patchDraft(state.workspace, { optimized: result.text })
        toast(t('tools.prompt_optimizer.workspace.rewrite'), 'success')
      } catch (error) {
        toast(errorText(error), 'error')
      } finally {
        set({ busy: null })
      }
    },
    useVersion: (record) => {
      patchDraft(get().workspace, { optimized: record.optimizedPrompt })
    },
    loadChain: (chain) => {
      const workspace = chain.currentRecord.workspace
      void get().setWorkspace(workspace, {
        prompt: chain.rootRecord.originalPrompt,
        optimized: chain.currentRecord.optimizedPrompt,
        chainId: chain.chainId,
        versions: chain.versions,
      })
    },
  }
}
