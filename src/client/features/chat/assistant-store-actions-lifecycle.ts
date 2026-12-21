
import { MESSAGE_PAGE_SIZE } from '@shared/assistant'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import type { AssistantState } from './assistant-store-types'
import { switchConversationScope, drainQueue, describeFailure, toast, interruptedDraft, stopRemoteStreamWatch, watchRemoteStream, MAX_LOADED_MESSAGES } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createLifecycleActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  openConversation: async (id, options) => {
    const state = get()
    const turn = state.turn
    // A reply still arriving belongs to its own conversation: navigating away keeps the request going
    // and drops only the view of it. What keeps the stream honest is the token on its turn — its events
    // find no turn to write to here, so they cannot land in the thread the reader moved to.
    if (turn && !turn.done && turn.conversationId !== id) set({ turn: null })
    // A remote marker belongs to the conversation it was read from; asking again below is what starts a
    // new watch when this thread has one too.
    stopRemoteStreamWatch()
    const focus = options?.focusMessageId ?? null
    // A muted chip is this thread's correction, not a setting: the next thread starts from the pointer.
    // The panel starts closed on every thread and shows no draft until that thread's own read lands.
    const scope = switchConversationScope(id)
    set({ activeId: id, ...scope, messages: [], messagesReady: false, messagesError: null, questions: [], remoteStreaming: false, remotePartial: null, remotePartialTruncated: false, noteContextOn: true, folderContextOn: true, canvasContextOn: true, todoContextOn: true, emailContextOn: true, navContextOn: true, databaseContextOn: true, musicContextOn: true, inknoteContextOn: true, artifacts: [], artifactsReady: false, artifactVersions: {}, canvasOpen: false, activeArtifactId: null, ephemeral: false, messagesBefore: null, messagesHasMore: false, messagesLoadingMore: false, messagesHasNewer: false, focusMessageId: focus })
    if (!id) {
      set({ messagesReady: true, messagesError: null, artifactsReady: true })
      void drainQueue(null)
      return
    }
    void drainQueue(id)
    void get().loadArtifacts()
    try {
      const detail = await api.assistant.conversation(id, focus
        ? { limit: String(MESSAGE_PAGE_SIZE), upto: focus }
        : { limit: String(MESSAGE_PAGE_SIZE) })
      if (get().activeId !== id) return
      // The server says whether a turn is being written somewhere else. A local turn for this very
      // conversation is not "remote" — it is the one on screen — but anything else is a reply this tab
      // can only watch, so it gets the placeholder and the poll that clears it when the writer finishes.
      const local = get().turn
      const remote = detail.streaming && !(local && !local.done && local.conversationId === id)
      set({
        messages: detail.messages,
        fileIndex: Object.fromEntries((detail.attachments ?? []).map((entry) => [entry.id, entry])),
        messagesReady: true,
        messagesError: null,
        messagesBefore: detail.nextBefore,
        messagesHasMore: detail.hasMore === true,
        messagesHasNewer: detail.hasNewer === true,
        remoteStreaming: remote,
        // Read from the row rather than from the list, which never carries a temporary conversation.
        ephemeral: detail.conversation.ephemeral === true,
        ...interruptedDraft(detail),
      })
      if (remote) watchRemoteStream(id, null, detail.runId ?? null)
    } catch (error) {
      if (get().activeId !== id) return
      // The banner's own headline comes from the catalog, so what belongs in this field is the reason the
      // route gave — and only that. Storing the translated sentence here (which is what it used to hold)
      // made the view's detail compare equal to the headline and drop itself, so the refusal that survived
      // in the toast was still missing from the one surface that stays on screen. With no reason to carry,
      // the generic sentence comes back and the detail line disappears as it should.
      set({ messagesReady: true, messagesError: describeFailure(error).detail ?? t('assistant.chat.load_failed') })
      toast(error)
    }
  },

  clearFocusMessage: () => set({ focusMessageId: null }),

  loadEarlierMessages: async () => {
    const state = get()
    const conversationId = state.activeId
    if (!conversationId || !state.messagesHasMore || state.messagesLoadingMore || !state.messagesBefore) return
    // The ceiling is about how much this tab keeps on screen, not about what the thread holds, so nothing
    // here touches `messagesHasMore`: a reader stopped at the limit still has older turns above the list,
    // and the page they are on is not the conversation. The view presents the control as unavailable and
    // says the reason; this is the same rule enforced where the fetch actually happens, because the find
    // panel and any other caller reach the store rather than the button.
    if (state.messages.length >= MAX_LOADED_MESSAGES) return
    set({ messagesLoadingMore: true })
    try {
      const detail = await api.assistant.conversation(conversationId, {
        limit: String(MESSAGE_PAGE_SIZE),
        before: state.messagesBefore,
      })
      // The reader may have moved to another thread while this page was in flight.
      if (get().activeId !== conversationId) {
        set({ messagesLoadingMore: false })
        return
      }
      const current = get().messages
      const seen = new Set(current.map((message) => message.id))
      set({
        messages: [...detail.messages.filter((message) => !seen.has(message.id)), ...current],
        fileIndex: { ...get().fileIndex, ...Object.fromEntries((detail.attachments ?? []).map((entry) => [entry.id, entry])) },
        messagesBefore: detail.nextBefore,
        messagesHasMore: detail.hasMore === true,
        messagesLoadingMore: false,
      })
    } catch (error) {
      set({ messagesLoadingMore: false })
      toast(error)
    }
  },

  newConversation: () => {
    const live = get().turn
    if (live && !live.done) return
    stopRemoteStreamWatch()
    // The pins go with the thread they were added to. They are "this turn's" by definition — the row the
    // composer draws is the record of what this question was asked about — so a new conversation that
    // inherited them would answer a question nobody asked, in a folder nobody named.
    const scope = switchConversationScope(null)
    set({ activeId: null, ...scope, messages: [], messagesReady: true, messagesError: null, remoteStreaming: false, remotePartial: null, remotePartialTruncated: false, turn: null, noteContextOn: true, folderContextOn: true, canvasContextOn: true, todoContextOn: true, emailContextOn: true, navContextOn: true, databaseContextOn: true, musicContextOn: true, inknoteContextOn: true, pageContextOn: true, artifacts: [], artifactsReady: true, artifactVersions: {}, canvasOpen: false, activeArtifactId: null, ephemeral: false })
    void drainQueue(null)
  },

  /**
   * Start a thread the reader asked not to keep.
   *
   * The conversation is made by the first turn rather than here, so it is created with the flag and with a
   * title taken from what was asked — the same path every other new conversation takes.
   */
  startTemporaryConversation: () => {
    const live = get().turn
    if (live && !live.done) return
    stopRemoteStreamWatch()
    const scope = switchConversationScope(null)
    set({ activeId: null, ...scope, messages: [], messagesReady: true, messagesError: null, remoteStreaming: false, remotePartial: null, remotePartialTruncated: false, turn: null, noteContextOn: true, folderContextOn: true, canvasContextOn: true, todoContextOn: true, emailContextOn: true, navContextOn: true, databaseContextOn: true, musicContextOn: true, inknoteContextOn: true, pageContextOn: true, artifacts: [], artifactsReady: true, artifactVersions: {}, canvasOpen: false, activeArtifactId: null, ephemeral: true })
    void drainQueue(null)
  },
  renameConversation: async (id, title) => {
    try {
      await api.assistant.renameConversation(id, title)
      await get().loadConversations()
    } catch (error) {
      toast(error)
    }
  },

  pinConversation: async (id, pinned) => {
    try {
      await api.assistant.pinConversation(id, pinned)
      await get().loadConversations()
      await get().loadFlagged()
    } catch (error) {
      toast(error)
    }
  },

  starConversation: async (id, starred) => {
    try {
      await api.assistant.starConversation(id, starred)
      await get().loadConversations()
      await get().loadFlagged()
    } catch (error) {
      toast(error)
    }
  },

  deleteConversation: async (id) => {
    try {
      await api.assistant.deleteConversation(id)
      if (get().activeId === id) {
        stopRemoteStreamWatch()
        set({ activeId: null, messages: [], turn: null, artifacts: [], artifactsReady: true, artifactVersions: {}, canvasOpen: false, activeArtifactId: null, ephemeral: false })
      }
      await get().loadConversations()
      await get().loadFlagged()
    } catch (error) {
      toast(error)
    }
  },
  } satisfies Partial<AssistantState>
}
