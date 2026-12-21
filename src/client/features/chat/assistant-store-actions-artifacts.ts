
import type { ToolActivity } from '@shared/assistant'
import { MAX_ARTIFACT_CONTENT_CHARS, MAX_ARTIFACT_TITLE_CHARS } from '@shared/assistant'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { leadingProse } from './chat-text'
import { useUi } from '../../store/ui'
import type { AssistantState } from './assistant-store-types'
import { toast } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createArtifactsActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  setCanvasOpen: (open) => set({ canvasOpen: open }),

  selectArtifact: (id) => set({ activeArtifactId: id, ...(id ? { canvasContextOn: true } : {}) }),

  loadArtifacts: async () => {
    const conversationId = get().activeId
    if (!conversationId) {
      set({ artifacts: [], artifactsReady: true })
      return
    }
    try {
      const { artifacts } = await api.assistant.conversationArtifacts(conversationId)
      // The reader may have switched threads while the read was in flight.
      if (get().activeId !== conversationId) return
      set({ artifacts, artifactsReady: true })
    } catch (error) {
      if (get().activeId !== conversationId) return
      set({ artifactsReady: true })
      toast(error)
    }
  },

  loadArtifactVersions: async (artifactId) => {
    const conversationId = get().activeId
    if (!conversationId) return
    const { versions } = await api.assistant.conversationArtifactVersions(conversationId, artifactId)
    // The reader may have switched threads while the read was in flight.
    if (get().activeId !== conversationId) return
    set((current) => ({ artifactVersions: { ...current.artifactVersions, [artifactId]: versions } }))
  },

  readArtifactVersion: async (artifactId, versionId) => {
    const conversationId = get().activeId
    if (!conversationId) throw new Error('No conversation is open.')
    const { version } = await api.assistant.conversationArtifactVersion(conversationId, artifactId, versionId)
    return version
  },

  restoreArtifactVersion: async (artifactId, versionId) => {
    const conversationId = get().activeId
    if (!conversationId) throw new Error('No conversation is open.')
    const { artifact } = await api.assistant.restoreConversationArtifact(conversationId, artifactId, versionId)
    set((current) => ({
      artifacts: current.artifacts.map((entry) => (entry.id === artifact.id ? artifact : entry)),
      // The head is new, so the list the history was showing is stale. It is read again when opened;
      // fetching it now would race the modal the reader is about to close.
      artifactVersions: { ...current.artifactVersions, [artifactId]: undefined },
    }))
    return artifact
  },

  createArtifactFromReply: async (text) => {
    const conversationId = get().activeId
    if (!conversationId) {
      // A draft hangs off a thread, so a reply can only be kept once one exists to hold it.
      useUi.getState().toast({ title: t('assistant.canvas.need_conversation'), tone: 'warning' })
      return
    }
    try {
      const { artifact } = await api.assistant.createConversationArtifact(conversationId, {
        // The reply's own opening line, so the panel's list reads as documents and not as timestamps.
        title: leadingProse(text).slice(0, MAX_ARTIFACT_TITLE_CHARS),
        content: text.slice(0, MAX_ARTIFACT_CONTENT_CHARS),
      })
      set((current) => ({
        artifacts: [artifact, ...current.artifacts],
        artifactsReady: true,
        canvasOpen: true,
        activeArtifactId: artifact.id,
        canvasContextOn: true,
      }))
    } catch (error) {
      toast(error)
    }
  },

  createDraft: async () => {
    try {
      let conversationId = get().activeId
      if (!conversationId) {
        const { conversation } = await api.assistant.createConversation()
        await get().openConversation(conversation.id)
        conversationId = conversation.id
      }
      const { artifact } = await api.assistant.createConversationArtifact(conversationId, { title: '', content: '' })
      set((current) => ({
        artifacts: [artifact, ...current.artifacts.filter((entry) => entry.id !== artifact.id)],
        artifactsReady: true,
        canvasOpen: true,
        activeArtifactId: artifact.id,
        canvasContextOn: true,
      }))
    } catch (error) {
      toast(error)
    }
  },

  saveArtifact: async (id, patch, options) => {
    const conversationId = get().activeId
    if (!conversationId) throw new Error('No conversation is open.')
    // The error is deliberately not toasted here: the panel owns the save line and the conflict banner,
    // and a toast that said the same thing in a corner would outlive the text it is about.
    const { artifact } = await api.assistant.updateConversationArtifact(conversationId, id, { ...patch, ...options })
    set((current) => ({ artifacts: current.artifacts.map((entry) => (entry.id === id ? artifact : entry)) }))
    return artifact
  },

  removeArtifact: async (id) => {
    const conversationId = get().activeId
    if (!conversationId) return
    try {
      await api.assistant.removeConversationArtifact(conversationId, id)
      set((current) => ({
        artifacts: current.artifacts.filter((entry) => entry.id !== id),
        // The panel falls back to its list when the draft it was showing is gone.
        activeArtifactId: current.activeArtifactId === id ? null : current.activeArtifactId,
      }))
    } catch (error) {
      toast(error)
    }
  },

  decideAction: async (actionId, approve, always = false, args) => {
    try {
      const action = approve
        ? await api.assistant.approveAction(actionId, always, args)
        : await api.assistant.declineAction(actionId)
      // An approved call may have answered with something: that answer is what the reader opens the row
      // to see, so it travels back with the card's own outcome. A cancelled call never ran and has none.
      const settle = (tool: ToolActivity) => (tool.approval?.id === actionId && action.action
        ? { ...tool, approval: action.action, ...(action.result ? { result: action.result } : {}) }
        : tool)
      // Only the row that carries this action is replaced. Mapping every message into a fresh object —
      // which is what this did — handed the whole transcript a new identity for one press: `MessageRow`
      // compares `message` by reference (ChatView's memo), so a hundred stored turns re-rendered and
      // re-parsed their Markdown because the reader approved a call in one of them.
      set((current) => ({
        messages: current.messages.map((message) => (
          message.tools.some((tool) => tool.approval?.id === actionId)
            ? { ...message, tools: message.tools.map(settle) }
            : message
        )),
        turn: current.turn
          ? { ...current.turn, tools: current.turn.tools.map(settle) }
          : current.turn,
      }))
      const view = get().view
      if (view === 'memory') await get().loadMemories()
      if (view === 'automations') await get().loadAutomations()
      if (view === 'skills') await get().loadSkills()
      // An approved write replayed outside the turn: there is no artifact frame to read, so the list is
      // asked again rather than left showing the version before the approval.
      if (approve) await get().loadArtifacts()
      // An approval runs after the turn has closed, so a surface that mirrors the tool's target (the
      // database Studio's schema tree) has no other frame to hear about it. The event names the tool and
      // nothing else: the page decides what in it needs re-reading.
      if (approve && action.action?.tool && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('inkstone:assistant-tool', { detail: { tool: action.action.tool } }))
      }
    } catch (error) {
      toast(error)
    }
  },
  } satisfies Partial<AssistantState>
}
