
import type { MessageFeedback } from '@shared/assistant'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import type { AssistantState } from './assistant-store-types'
import { toast, reportFailure, TAG_ROW_ATTEMPTS, TAG_ROW_POLL_MS } from './assistant-store-support'
import type { AssistantStoreGet, AssistantStoreSet } from './assistant-store-types'

export function createMessagesActions(set: AssistantStoreSet, get: AssistantStoreGet) {
  return {
  loadAnswerVersions: async (messageId) => {
    const cached = get().answerVersions[messageId]
    if (cached) return cached
    const conversationId = get().activeId
    if (!conversationId) return []
    try {
      const { versions } = await api.assistant.answerVersions(conversationId, messageId)
      set((current) => ({ answerVersions: { ...current.answerVersions, [messageId]: versions } }))
      return versions
    } catch (error) {
      toast(error)
      return []
    }
  },

  activateAnswerVersion: async (messageId, versionId) => {
    const conversationId = get().activeId
    if (!conversationId) return
    try {
      const { message } = await api.assistant.activateAnswerVersion(conversationId, messageId, versionId)
      // The turn's own row changed, and the list of histories has to be re-read: what was live is now
      // filed, and the entry the reader just chose is the one that is not.
      set((current) => ({
        messages: current.messages.map((entry) => (entry.id === message.id ? message : entry)),
        answerVersions: { ...current.answerVersions, [messageId]: undefined },
      }))
      void get().loadAnswerVersions(messageId)
    } catch (error) {
      toast(error)
    }
  },

  editMessage: async (messageId, content, options) => {
    const conversationId = get().activeId
    if (!conversationId) return
    try {
      const title = get().conversations.find((entry) => entry.id === conversationId)?.title || t('assistant.chat.untitled')
      // The suffix is named here for the same reason the fork action names it here: a title is interface
      // copy, and the worker carries no catalog.
      const result = await api.assistant.editMessage(conversationId, messageId, content, options?.keepBranch
        ? `${title}${t('assistant.chat.fork_suffix')}`.slice(0, 200)
        : undefined)
      await get().openConversation(conversationId)
      await get().loadConversations()
      if (result.branch) {
        useUi.getState().toast({ title: t('assistant.chat.branch_kept', { title: result.branch.title }), tone: 'success' })
      } else if (result.removed > 0) {
        // The dialog says the turns below go; this says how many actually did, which is the difference
        // between a warning and a receipt.
        useUi.getState().toast({ title: t('assistant.chat.edit_removed', { count: result.removed }) })
      }
      await get().send('', { retry: true })
    } catch (error) {
      toast(error)
    }
  },

  removeMessage: async (messageId) => {
    const conversationId = get().activeId
    if (!conversationId) return
    try {
      // The rows the server kept come back with the answer, so the thread is re-read from what is
      // actually stored rather than from a guess about which rows the pair covered.
      const { messages } = await api.assistant.removeMessage(conversationId, messageId)
      if (get().activeId === conversationId) set({ messages, answerVersions: {} })
    } catch (error) {
      toast(error)
    }
  },

  rateAnswer: async (messageId, feedback) => {
    const state = get()
    const conversationId = state.activeId
    const current = state.messages.find((message) => message.id === messageId)?.feedback
    // Pressing the same thumb again takes the verdict back, which is what a reader expects a toggle to
    // do — and the only way to undo a mis-press without a dialog.
    const next = current === feedback ? null : feedback
    // Painted before the round trip: a verdict is the reader's opinion, not the server's, and the row is
    // put back where it was if the write is refused.
    const paint = (value: MessageFeedback | undefined) => set((s) => ({
      messages: s.messages.map((message) => {
        if (message.id !== messageId) return message
        const { feedback: _dropped, ...rest } = message
        return value ? { ...rest, feedback: value } : rest
      }),
    }))
    paint(next ?? undefined)
    if (!conversationId) return
    try {
      const { message } = await api.assistant.rateAnswer(conversationId, messageId, next)
      paint(message.feedback)
    } catch (error) {
      paint(current)
      toast(error)
    }
  },

  toggleMessageSaved: async (messageId, report) => {
    const state = get()
    // The thread the row lives on is read from the row itself rather than from whatever is open: the shelf
    // takes a keep off a turn in another conversation, and `activeId` there names the wrong thread.
    const conversationId = state.messages.find((message) => message.id === messageId)?.conversationId ?? state.activeId
    if (!conversationId) return false
    try {
      const answer = await api.assistant.setMessageSaved(conversationId, messageId)
      // After the await, and from the server's number: the row on screen is made to agree with the row in
      // the account, which is what lets the press be a toggle the reader can trust from either side.
      set((current) => ({
        messages: current.messages.map((message) => (message.id === messageId ? { ...message, savedAt: answer.savedAt } : message)),
      }))
      return true
    } catch (error) {
      reportFailure(error, report)
      return false
    }
  },

  forkFrom: async (messageId) => {
    const state = get()
    const conversationId = state.activeId
    if (!conversationId) return
    const source = state.conversations.find((entry) => entry.id === conversationId)
    // The suffix is named here rather than on the server because a conversation's name is interface copy
    // and the worker carries no catalog — the same reason the fork route takes the title as an argument.
    const title = `${source?.title || t('assistant.chat.untitled')}${t('assistant.chat.fork_suffix')}`
    try {
      const { conversation } = await api.assistant.forkConversation(conversationId, messageId, title.slice(0, 200))
      await get().loadConversations()
      await get().openConversation(conversation.id)
      useUi.getState().toast({ title: t('assistant.chat.forked', { title: conversation.title }), tone: 'success' })
    } catch (error) {
      toast(error)
    }
  },

  promoteConversation: async (body) => {
    try {
      const { conversation } = await api.assistant.promoteConversation(body)
      await get().loadConversations()
      await get().openConversation(conversation.id)
      return conversation.id
    } catch (error) {
      toast(error)
      return null
    }
  },

  removeMessages: async (ids) => {
    const conversationId = get().activeId
    if (!conversationId || !ids.length) return
    try {
      const { messages } = await api.assistant.deleteMessages(conversationId, ids)
      if (get().activeId === conversationId) set({ messages, answerVersions: {} })
    } catch (error) {
      toast(error)
    }
  },

  setConversationQuery: async (query) => {
    set({ conversationQuery: query })
    await get().loadConversations()
  },

  loadTaxonomy: async () => {
    try {
      const [folders, tags, projects] = await Promise.all([
        api.assistant.conversationFolders(),
        api.assistant.conversationTags(),
        api.assistant.conversationProjects(),
      ])
      set({
        folderNodes: folders.folders,
        unfiledCount: folders.unfiled,
        tagNodes: tags.tags,
        projectNodes: projects.projects,
        unfiledProjectCount: projects.unfiled,
      })
      // A filter restored from this device can name a row that is gone — deleted, or merged away on
      // another machine. Left alone it answers "no conversations" forever, with no row in the picker
      // left to click it off, so a choice the real tree no longer offers is dropped as soon as the
      // tree is known.
      const state = get()
      if (state.folderFilter !== 'all' && state.folderFilter !== 'none'
        && !folders.folders.some((node) => node.id === state.folderFilter)) await state.setFolderFilter('all')
      if (state.projectFilter !== 'all' && state.projectFilter !== 'none'
        && !projects.projects.some((node) => node.id === state.projectFilter)) await state.setProjectFilter('all')
      if (state.tagFilter && !tags.tags.some((tag) => tag.id === state.tagFilter)) await state.setTagFilter(null)
    } catch (error) {
      toast(error)
    }
  },

  setFolderFilter: async (value) => {
    set({ folderFilter: value })
    await get().loadConversations()
  },

  setProjectFilter: async (value) => {
    set({ projectFilter: value })
    await get().loadConversations()
  },

  setTagFilter: async (tagId) => {
    set({ tagFilter: tagId })
    await get().loadConversations()
  },

  setOriginFilter: async (origin) => {
    set({ originFilter: origin })
    await get().loadConversations()
  },

  setListTab: async (tab) => {
    set({ listTab: tab })
    if (tab === 'starred' || tab === 'pinned' || tab === 'archived') await get().loadFlagged()
  },

  loadFlagged: async () => {
    try {
      const [starred, pinned, archived] = await Promise.all([
        api.assistant.conversations({ starred: '1', archived: '0' }),
        api.assistant.conversations({ pinned: '1', archived: '0' }),
        api.assistant.conversations({ archived: '1' }),
      ])
      set({ flagged: { starred: starred.conversations, pinned: pinned.conversations, archived: archived.conversations } })
    } catch (error) {
      toast(error)
    }
  },

  archiveConversation: async (id, archived) => {
    try {
      await api.assistant.setConversationArchived(id, archived)
      await get().loadConversations()
      // The tab the reader is looking at has to lose the row too, or it goes on offering something that
      // has just been filed away — and the other shortlists may have gained one.
      await get().loadFlagged()
    } catch (error) {
      toast(error)
    }
  },

  moveConversation: async (id, folderId) => {
    try {
      await api.assistant.moveConversation(id, folderId)
      await get().loadConversations()
      await get().loadTaxonomy()
    } catch (error) {
      toast(error)
    }
  },

  setConversationProject: async (id, projectId) => {
    try {
      await api.assistant.setConversationProject(id, projectId)
      await get().loadConversations()
    } catch (error) {
      toast(error)
    }
  },

  setConversationNote: async (id, noteId) => {
    try {
      await api.assistant.setConversationNote(id, noteId)
      await get().loadConversations()
    } catch (error) {
      toast(error)
    }
  },

  setConversationSettings: async (id, settings) => {
    try {
      const { conversation } = await api.assistant.setConversationSettings(id, settings)
      set((state) => ({ conversations: state.conversations.map((entry) => (entry.id === id ? conversation : entry)) }))
      return true
    } catch (error) {
      toast(error)
      return false
    }
  },

  loadQuestions: async (conversationId) => {
    const id = conversationId ?? get().activeId
    if (!id) {
      set({ questions: [] })
      return
    }
    try {
      const { questions } = await api.assistant.pendingQuestions(id)
      // The reader may have left the thread while this was in flight; another thread's question must not
      // appear above the one they are reading now.
      if (get().activeId !== id) return
      set({ questions })
    } catch {
      // The panel is an addition to a turn that is already running. A refused listing leaves the card out
      // rather than replacing the transcript with an error; the turn itself keeps running and can be
      // stopped from the composer.
    }
  },

  answerQuestion: async (questionId, answers) => {
    const id = get().activeId
    if (!id) return false
    try {
      await api.assistant.answerQuestion(id, questionId, answers)
      set((state) => ({ questions: state.questions.filter((question) => question.id !== questionId) }))
      return true
    } catch (error) {
      toast(error)
      return false
    }
  },

  cancelQuestion: async (questionId) => {
    const id = get().activeId
    if (!id) return false
    try {
      await api.assistant.cancelQuestion(id, questionId)
      set((state) => ({ questions: state.questions.filter((question) => question.id !== questionId) }))
      return true
    } catch (error) {
      toast(error)
      return false
    }
  },

  toggleConversationTag: async (id, tagId, on) => {
    try {
      if (on) await api.assistant.addConversationTag(id, tagId)
      else await api.assistant.removeConversationTag(id, tagId)
      await get().loadConversations()
      await get().loadTaxonomy()
    } catch (error) {
      toast(error)
    }
  },

  attachNewTag: async (id, tagId) => {
    for (let attempt = 0; attempt < TAG_ROW_ATTEMPTS; attempt++) {
      await get().loadTaxonomy()
      if (get().tagNodes.some((tag) => tag.id === tagId)) {
        await get().toggleConversationTag(id, tagId, true)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, TAG_ROW_POLL_MS))
    }
    // The row never came back. `createTag` has already said so if the server refused it; this is the
    // case where it is simply not there yet, and the label did not reach the conversation.
    useUi.getState().toast({ title: t('assistant.toast.failed'), tone: 'danger' })
  },
  } satisfies Partial<AssistantState>
}
