/** Prompt optimizer client state types, drafts, and message helpers. */
import type { ConversationMessage, EvaluationOutcome, PromptRecord, ToolDefinition, Workspace } from '@shared/tools/prompt-optimizer/types'
import { PROMPT_OPTIMIZER_NAV_VIEWS, WORKSPACES, type PromptOptimizerNavView } from '@shared/tools/prompt-optimizer/types'
import { type EvaluateResult, type ModelCatalogue } from './api'
import { t, translateApiError } from '../../../lib/i18n'
import { useUiStore } from '../../../lib/ui-store'
export const toast = (message: string, tone: 'success' | 'error' | 'warning' | 'default' = 'default') =>
  useUiStore.getState().toast(message, tone)

export function navViewLabel(view: PromptOptimizerNavView): string {
  switch (view) {
    case 'basic_system': return t('tools.prompt_optimizer.nav.basic_system')
    case 'basic_user': return t('tools.prompt_optimizer.nav.basic_user')
    case 'pro_multi': return t('tools.prompt_optimizer.nav.pro_multi')
    case 'pro_variable': return t('tools.prompt_optimizer.nav.pro_variable')
    case 'image_text2image': return t('tools.prompt_optimizer.nav.image_text2image')
    case 'image_image2image': return t('tools.prompt_optimizer.nav.image_image2image')
    case 'image_multiimage': return t('tools.prompt_optimizer.nav.image_multiimage')
    case 'video_text2video': return t('tools.prompt_optimizer.nav.video_text2video')
    case 'video_image2video': return t('tools.prompt_optimizer.nav.video_image2video')
    case 'arena': return t('tools.prompt_optimizer.nav.arena')
    case 'favorites': return t('tools.prompt_optimizer.nav.favorites')
    case 'templates': return t('tools.prompt_optimizer.nav.templates')
    case 'history': return t('tools.prompt_optimizer.nav.history')
    case 'datasets': return t('tools.prompt_optimizer.nav.datasets')
    case 'evaluations': return t('tools.prompt_optimizer.nav.evaluations')
    case 'usage': return t('tools.prompt_optimizer.nav.usage')
    case 'settings': return t('tools.prompt_optimizer.nav.settings')
  }
}

export interface TestGroup {
  id: string
  input: string
  output: string
  reasoning: string
  toolCalls: { name: string; arguments: string }[]
  status: 'idle' | 'running' | 'done' | 'failed'
  /** Baseline is the reference run; candidate is what the current prompt produces. */
  variant: 'baseline' | 'candidate'
  modelId: string
}

export interface ImagePromptPreview {
  text: string
  prompt: string
  variableDefaults: Record<string, string>
  rawText: string
  modelLabel?: string
}

export interface WorkspaceDraft {
  prompt: string
  optimized: string
  reasoning: string
  chainId: string
  versions: PromptRecord[]
  currentVersionId: string
  evaluation: EvaluationOutcome | null
  analysis: string
  iterateInput: string
  testOutput: string
  testReasoning: string
  testGroups: TestGroup[]
  messages: ConversationMessage[]
  selectedMessageId: string
  tools: ToolDefinition[]
  imageIds: string[]
  focus: string
  templateId: string
  modelId: string
  label: string
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheMissTokens: number } | null
}

/** The two workspaces whose unit of work is a conversation rather than one prompt. */
export function isConversationWorkspace(workspace: Workspace): boolean {
  return workspace === 'pro_multi' || workspace === 'pro_variable'
}

export function emptyDraft(workspace: Workspace): WorkspaceDraft {
  return {
    prompt: '',
    optimized: '',
    reasoning: '',
    chainId: '',
    versions: [],
    currentVersionId: '',
    evaluation: null,
    analysis: '',
    iterateInput: '',
    testOutput: '',
    testReasoning: '',
    testGroups: [{ id: 'g1', input: '', output: '', reasoning: '', toolCalls: [], status: 'idle', variant: 'baseline', modelId: '' }],
    messages: isConversationWorkspace(workspace) ? [{ id: 'm1', role: 'system', content: '' }] : [],
    selectedMessageId: '',
    tools: [],
    imageIds: [],
    focus: '',
    templateId: '',
    modelId: '',
    label: '',
    usage: null,
  }
}

/** Clears the per-workspace work while preserving workspace preferences such as template and model. */
export function resetDraft(workspace: Workspace, testGroupCount = 1): Partial<WorkspaceDraft> {
  return {
    prompt: '',
    optimized: '',
    reasoning: '',
    analysis: '',
    chainId: '',
    versions: [],
    currentVersionId: '',
    evaluation: null,
    usage: null,
    testOutput: '',
    testReasoning: '',
    iterateInput: '',
    focus: '',
    selectedMessageId: '',
    label: '',
    imageIds: [],
    messages: isConversationWorkspace(workspace) ? [{ id: 'm1', role: 'system', content: '' }] : [],
    testGroups: defaultTestGroups(testGroupCount),
  }
}

export function emptyDrafts(): Record<Workspace, WorkspaceDraft> {
  return Object.fromEntries(WORKSPACES.map((workspace) => [workspace, emptyDraft(workspace)])) as Record<Workspace, WorkspaceDraft>
}

export function defaultTestGroups(count: number): TestGroup[] {
  return Array.from({ length: Math.max(1, count) }, (_, index) => ({
    id: `g${index + 1}`,
    input: '',
    output: '',
    reasoning: '',
    toolCalls: [],
    status: 'idle' as const,
    variant: index === 0 ? 'baseline' as const : 'candidate' as const,
    modelId: '',
  }))
}

export function normalizeTestGroup(group: Partial<TestGroup>, index: number): TestGroup {
  return {
    id: group.id || `g${index + 1}`,
    input: typeof group.input === 'string' ? group.input : '',
    output: typeof group.output === 'string' ? group.output : '',
    reasoning: typeof group.reasoning === 'string' ? group.reasoning : '',
    toolCalls: Array.isArray(group.toolCalls) ? group.toolCalls : [],
    status: group.status ?? 'idle',
    variant: group.variant === 'candidate' ? 'candidate' : 'baseline',
    modelId: typeof group.modelId === 'string' ? group.modelId : '',
  }
}

export function withDefaultGroups(draft: WorkspaceDraft, count: number, sessionHadGroups: boolean): WorkspaceDraft {
  if (sessionHadGroups || count <= 1) return draft
  if (draft.testGroups.length !== 1 || draft.testGroups[0]?.input) return draft
  return { ...draft, testGroups: defaultTestGroups(count) }
}

export function mergeDraft(workspace: Workspace, state: Record<string, unknown> | null | undefined): WorkspaceDraft {
  const base = emptyDraft(workspace)
  if (!state || typeof state !== 'object') return base
  const source = state as Partial<WorkspaceDraft>
  return {
    ...base,
    ...source,
    reasoning: typeof source.reasoning === 'string' ? source.reasoning : '',
    currentVersionId: typeof source.currentVersionId === 'string' ? source.currentVersionId : '',
    label: typeof source.label === 'string' ? source.label : '',
    evaluation: source.evaluation && typeof source.evaluation === 'object' ? source.evaluation : null,
    testGroups: Array.isArray(source.testGroups) && source.testGroups.length
      ? source.testGroups.map((group, index) => normalizeTestGroup(group, index))
      : base.testGroups,
    messages: isConversationWorkspace(workspace)
      ? (Array.isArray(source.messages) && source.messages.length ? source.messages : base.messages)
      : [],
    tools: Array.isArray(source.tools) ? source.tools : [],
    imageIds: Array.isArray(source.imageIds) ? source.imageIds : [],
  }
}

export const defaultModels: ModelCatalogue = { text: [], image: [], video: [], videoCapable: false, activeModelId: '' }

export function messageId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * The first optimization of a selected message is the point where its pre-optimization text stops
 * being recoverable from the draft, so V0 is snapshotted once and never overwritten afterwards.
 */
export function messagesWithOriginalSnapshot(workspace: Workspace, draft: WorkspaceDraft): ConversationMessage[] {
  if (!isConversationWorkspace(workspace) || !draft.selectedMessageId) return draft.messages
  return draft.messages.map((message) => (
    message.id === draft.selectedMessageId && !message.originalContent
      ? { ...message, originalContent: message.content }
      : message
  ))
}

/**
 * The conversation chain a test runs.
 *
 * `baseline` is the selected message at its V0 text (`originalContent`, falling back to the current
 * text because the draft never overwrites the message itself); `candidate` is the same chain with the
 * optimized result in that slot. Every other message stays shared so the two runs differ only in the
 * message under test.
 */
export function conversationTestMessages(draft: WorkspaceDraft, variant: 'baseline' | 'candidate'): ConversationMessage[] {
  const selectedId = draft.selectedMessageId
  if (!selectedId) return draft.messages
  const selected = draft.messages.find((message) => message.id === selectedId)
  if (!selected) return draft.messages
  const content = variant === 'candidate'
    ? (draft.optimized || selected.content)
    : (selected.originalContent ?? selected.content)
  return draft.messages.map((message) => (message.id === selectedId ? { ...message, content } : message))
}

export function errorText(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message
    try {
      const parsed = JSON.parse(message) as { error?: { code?: string; message?: string } | string }
      if (typeof parsed.error === 'string') return parsed.error
      if (parsed.error?.message) {
        return parsed.error.code ? translateApiError(parsed.error.code, parsed.error.message) : parsed.error.message
      }
    } catch {
      // Plain text, which is what the API returns when the request never reached the router.
    }
    return message
  }
  return t('tools.prompt_optimizer.errors.upstream').replace('{message}', 'unknown')
}

export function promptOptimizerViewFromSearch(search: string): PromptOptimizerNavView | null {
  const candidate = new URLSearchParams(search).get('view')
  if (!candidate) return null
  return PROMPT_OPTIMIZER_NAV_VIEWS.includes(candidate as PromptOptimizerNavView) ? (candidate as PromptOptimizerNavView) : null
}

export type { EvaluateResult, ModelCatalogue }
