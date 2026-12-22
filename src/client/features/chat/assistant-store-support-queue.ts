

import type { AssistantState, ComposerDraft, PendingAttachment, QueuedTurn } from './assistant-store-types'
import { assistantStore } from './assistant-store-ref'

export const inflight = new Map<number, AbortController>()
export const uploadAborts = new Map<string, AbortController>()
export const inflightConversations = new Map<number, string | null>()
export const composerDrafts = new Map<string | null, ComposerDraft>()
export const conversationQueues = new Map<string | null, QueuedTurn[]>()
let turnSeq = 0
const conversationRequestState = { value: 0 }
export function nextTurnToken(): number { return ++turnSeq }
export function nextConversationRequest(): number { return ++conversationRequestState.value }
export function currentConversationRequest(): number { return conversationRequestState.value }

export function draftOf(state: AssistantState): ComposerDraft {
  return { pending: state.pending, turnTools: state.turnTools, turnScopes: state.turnScopes }
}

export function draftFor(conversationId: string | null): ComposerDraft {
  return composerDrafts.get(conversationId) ?? { pending: [], turnTools: [], turnScopes: [] }
}

export function replaceDraft(conversationId: string | null, patch: Partial<ComposerDraft>): void {
  const state = assistantStore().getState()
  const next = { ...(state.activeId === conversationId ? draftOf(state) : draftFor(conversationId)), ...patch }
  composerDrafts.set(conversationId, next)
  if (state.activeId === conversationId) assistantStore().setState(next)
}

export function updatePending(conversationId: string | null, update: (pending: PendingAttachment[]) => PendingAttachment[]): void {
  const state = assistantStore().getState()
  replaceDraft(conversationId, { pending: update(state.activeId === conversationId ? state.pending : draftFor(conversationId).pending) })
}

export function queueFor(conversationId: string | null): QueuedTurn[] {
  return conversationQueues.get(conversationId) ?? []
}

export function replaceQueue(conversationId: string | null, queued: QueuedTurn[]): void {
  conversationQueues.set(conversationId, queued)
  if (assistantStore().getState().activeId === conversationId) assistantStore().setState({ queued })
}

export function switchConversationScope(conversationId: string | null): ComposerDraft & { queued: QueuedTurn[] } {
  const state = assistantStore().getState()
  if (state.activeId === conversationId) return { ...draftOf(state), queued: state.queued }
  composerDrafts.set(state.activeId, draftOf(state))
  conversationQueues.set(state.activeId, state.queued.filter((entry) => entry.conversationId === state.activeId))
  return { ...draftFor(conversationId), queued: queueFor(conversationId) }
}

export function moveConversationScope(from: string | null, to: string | null): void {
  if (from === to) return
  const draft = composerDrafts.get(from)
  if (draft) {
    composerDrafts.delete(from)
    composerDrafts.set(to, draft)
  }
  const queued = queueFor(from).map((entry) => ({ ...entry, conversationId: to }))
  conversationQueues.delete(from)
  replaceQueue(to, queued)
  const state = assistantStore().getState()
  if (state.activeId === from || state.activeId === to) assistantStore().setState({ activeId: to, queued })
}

export async function drainQueue(conversationId: string | null): Promise<void> {
  const state = assistantStore().getState()
  if (state.activeId !== conversationId) return
  const turn = state.turn
  if (turn && (!turn.done || turn.streamClosed === false) && (turn.conversationId ?? state.activeId) === conversationId) return
  if ([...inflightConversations.values()].includes(conversationId)) return
  const next = state.queued.find((entry) => entry.conversationId === conversationId)
  if (!next) return
  replaceQueue(conversationId, state.queued.filter((entry) => entry.id !== next.id))
  const accepted = await assistantStore().getState().send(next.text, next.modelId ? { modelId: next.modelId } : undefined)
  if (!accepted) {
    if (assistantStore().getState().activeId === conversationId) assistantStore().getState().seedComposer(next.text)
    else replaceQueue(conversationId, [next, ...queueFor(conversationId)])
  }
}
