
import { CONVERSATION_PAGE_SIZE } from '@shared/assistant'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import type { AssistantState } from './assistant-store-types'
import { currentConversationRequest, nextConversationRequest, describeFailure, toast, settlePicked, failureLine } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createConversationActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  setView: (view) => set({ view }),

  bootstrap: async (force = false) => {
    if (get().loaded && !force) return
    if (get().loading) return
    set({ loading: true, error: null })
    try {
      const [settings, conversations] = await Promise.all([
        api.assistant.settings(),
        // The everyday list leaves archived conversations out; the archive tab is where they are read.
        api.assistant.conversations({ archived: '0' }),
      ])
      set({
        settings: settings.settings,
        models: settings.models,
        conversations: conversations.conversations,
        view: get().loaded ? get().view : settings.settings.startView,
        loaded: true,
        loading: false,
      })
      const active = get().activeId
      if (active) await get().openConversation(active)
      else await get().openConversation(conversations.conversations[0]?.id ?? null)
      void get().loadProviders()
      void get().loadNotifications()
      // The composer’s / picker lists the reader’s own MCP tools, so they have to be known before the
      // first slash is typed — otherwise the picker shows only the built-ins until settings are opened.
      void get().loadMcp()
      void get().loadCursorCommands()
    } catch (error) {
      set({ loading: false, error: failureLine(error) })
      toast(error)
    }
  },

  loadProviders: async () => {
    try {
      const result = await api.assistant.providers()
      set({ providers: result.providers })
    } catch (error) {
      toast(error)
    }
  },

  loadConversations: async () => {
    const token = nextConversationRequest()
    set({ conversationsLoading: true, conversationsError: null })
    try {
      const state = get()
      const query = state.conversationQuery.trim()
      const params: { q?: string, folder?: string, project?: string, tag?: string, origin?: string, archived?: string, limit?: string } = {}
      if (query) params.q = query
      if (state.folderFilter !== 'all') params.folder = state.folderFilter
      if (state.projectFilter !== 'all') params.project = state.projectFilter
      if (state.tagFilter) params.tag = state.tagFilter
      if (state.originFilter !== 'all') params.origin = state.originFilter
      // Always sent, so no view of this list ever shows a conversation the reader has put away.
      params.archived = '0'
      params.limit = String(CONVERSATION_PAGE_SIZE)
      const result = await api.assistant.conversations(params)
      if (token !== currentConversationRequest()) return
      set({
        conversations: result.conversations,
        conversationsCursor: result.nextCursor,
        conversationsHasMore: result.nextCursor !== null,
        conversationsLoadingMore: false,
        conversationsLoading: false,
        conversationsError: null,
      })
    } catch (error) {
      if (token !== currentConversationRequest()) return
      set({ conversationsLoadingMore: false, conversationsLoading: false, conversationsError: describeFailure(error).detail ?? t('assistant.chat.load_failed') })
      toast(error)
    }
  },

  startPickingConversations: (id) => set({ conversationPicks: new Set(id ? [id] : []) }),

  toggleConversationPick: (id) => set((state) => {
    if (!state.conversationPicks) return state
    const next = new Set(state.conversationPicks)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return { conversationPicks: next }
  }),

  cancelConversationPicks: () => set({ conversationPicks: null }),

  archivePickedConversations: async () => {
    const picks = get().conversationPicks
    if (!picks?.size) return
    await settlePicked(picks, (id) => api.assistant.setConversationArchived(id, true), null)
  },

  deletePickedConversations: async () => {
    const picks = get().conversationPicks
    if (!picks?.size) return
    await settlePicked(picks, (id) => api.assistant.deleteConversation(id), get().activeId)
  },

  loadMoreConversations: async () => {
    const state = get()
    // One page at a time: the scroll handler fires on every frame near the bottom, and a second request
    // would append the same page twice.
    if (!state.conversationsHasMore || state.conversationsLoadingMore || !state.conversationsCursor) return
    const token = currentConversationRequest()
    set({ conversationsLoadingMore: true })
    try {
      const params: { q?: string, folder?: string, project?: string, tag?: string, origin?: string, archived?: string, limit?: string, cursor?: string } = {
        archived: '0',
        limit: String(CONVERSATION_PAGE_SIZE),
        cursor: state.conversationsCursor,
      }
      const query = state.conversationQuery.trim()
      if (query) params.q = query
      if (state.folderFilter !== 'all') params.folder = state.folderFilter
      if (state.projectFilter !== 'all') params.project = state.projectFilter
      if (state.tagFilter) params.tag = state.tagFilter
      if (state.originFilter !== 'all') params.origin = state.originFilter
      const result = await api.assistant.conversations(params)
      // A filter change or a fresh load happened while this page was in flight; its rows belong to the
      // list the reader has already left.
      if (token !== currentConversationRequest()) return
      const seen = new Set(get().conversations.map((entry) => entry.id))
      set({
        conversations: [...get().conversations, ...result.conversations.filter((entry) => !seen.has(entry.id))],
        conversationsCursor: result.nextCursor,
        conversationsHasMore: result.nextCursor !== null,
        conversationsLoadingMore: false,
      })
    } catch (error) {
      set({ conversationsLoadingMore: false })
      toast(error)
    }
  },
  } satisfies Partial<AssistantState>
}
