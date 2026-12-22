
import type { EmailBatchOrganizeInput, EmailBatchOrganizeResult, EmailSummary } from '@shared/email/model'
import { EMAIL_BATCH_MAX_MESSAGES, EMAIL_BATCH_ORGANIZE_MAX_MESSAGES, normalizeEmailInbox } from '@shared/email/model'
import { parseEmailSearchQuery } from '@shared/email/search'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { emailErrorText } from './errors'
import { adjustFolderUnread, beginMutation, findSummary, isCurrentMutation, sortedThread, updateSummary, updateThread } from './email-store-support'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { emailSequences } from './email-store-sequences'

async function runBatchOrganize(accountId: string, input: EmailBatchOrganizeInput): Promise<EmailBatchOrganizeResult> {
  const ids = [...new Set(input.ids)]
  const result: EmailBatchOrganizeResult = { updated: 0, failedIds: [] }
  for (let offset = 0; offset < ids.length; offset += EMAIL_BATCH_ORGANIZE_MAX_MESSAGES) {
    const chunk = ids.slice(offset, offset + EMAIL_BATCH_ORGANIZE_MAX_MESSAGES)
    const part = await api.email.batchOrganizeEmails(accountId, { ...input, ids: chunk })
    result.updated += part.updated
    result.failedIds.push(...part.failedIds)
  }
  return result
}

function patchSummaries<T extends EmailSummary>(list: readonly T[], ids: ReadonlySet<string>, patch: Partial<EmailSummary>): T[] {
  return list.map((entry) => ids.has(entry.id) ? { ...entry, ...patch } : entry)
}

export function createEmailMessageActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'openMessage' | 'clearOpenMessage' | 'toggleSelected' | 'selectRange' | 'selectAll' | 'clearSelection' | 'batchEmails' | 'batchEmailsWithUndo' | 'undoEmails' | 'tagEmails' | 'setEmailsImportant' | 'snoozeEmails' | 'collectMatchingIds' | 'markThreadRead' | 'setRead' | 'toggleStar' | 'toggleImportant' | 'setFocused' | 'muteThread' | 'setFollowUp' | 'moveMessage' | 'deleteMessage' | 'snoozeMessage' | 'unsnoozeMessage' | 'retrySend'> {
  return {
openMessage: async (accountId, messageId) => {
    const sequence = ++emailSequences.message
    emailSequences.messageAbort?.abort()
    const abort = new AbortController()
    emailSequences.messageAbort = abort
    set({
      selectedId: messageId,
      selectedMessage: null,
      selectedStatus: 'loading',
      selectedError: null,
      thread: [],
      threadStatus: 'loading',
      threadError: null,
    })
    try {
      const message = await api.email.getEmail(accountId, messageId, abort.signal)
      if (sequence !== emailSequences.message) return
      let thread = [message]
      let threadError: string | null = null
      if (message.threadId) {
        try {
          const rows = await api.email.getThread(accountId, message.threadId, abort.signal)
          if (sequence !== emailSequences.message) return
          if (rows.length > 0) thread = rows
        } catch (reason) {
          if (abort.signal.aborted || sequence !== emailSequences.message) return
          threadError = emailErrorText(reason)
        }
      }
      const sorted = sortedThread(thread)
      const selected = sorted.find((entry) => entry.id === message.id) ?? message
      set({
        selectedMessage: selected,
        selectedStatus: 'ready',
        selectedError: null,
        thread: sorted,
        threadStatus: threadError ? 'error' : 'ready',
        threadError,
      })
      if (sorted.some((entry) => !entry.read)) {
        const settings = get().accounts.find((entry) => entry.id === accountId)?.settings
        const { readOnOpen } = normalizeEmailInbox(settings)
        if (readOnOpen === 'thread') void get().markThreadRead(accountId, selected)
        else if (readOnOpen === 'message' && !selected.read) void get().setRead(accountId, selected.id, true)
      }
    } catch (reason) {
      if (abort.signal.aborted || sequence !== emailSequences.message) return
      const error = emailErrorText(reason)
      set({
        selectedStatus: 'error',
        selectedError: error,
        threadStatus: 'error',
        threadError: error,
      })
    }
  },

  clearOpenMessage: () => {
    emailSequences.message += 1
    set({
      selectedId: null,
      selectedMessage: null,
      selectedStatus: 'idle',
      selectedError: null,
      thread: [],
      threadStatus: 'idle',
      threadError: null,
    })
  },

  toggleSelected: (id) => set((state) => {
    const selectedIds = new Set(state.selectedIds)
    if (selectedIds.has(id)) selectedIds.delete(id)
    else selectedIds.add(id)
    return { selectedIds, selectionAnchorId: id }
  }),

  selectRange: (id) => set((state) => {
    const ids = state.messages.map((entry) => entry.id)
    const anchorIndex = state.selectionAnchorId ? ids.indexOf(state.selectionAnchorId) : -1
    const targetIndex = ids.indexOf(id)
    if (anchorIndex < 0 || targetIndex < 0) {
      const selectedIds = new Set(state.selectedIds)
      selectedIds.add(id)
      return { selectedIds, selectionAnchorId: id }
    }
    const start = Math.min(anchorIndex, targetIndex)
    const end = Math.max(anchorIndex, targetIndex)
    const selectedIds = new Set(state.selectedIds)
    for (const entry of ids.slice(start, end + 1)) selectedIds.add(entry)
    return { selectedIds, selectionAnchorId: id }
  }),

  selectAll: (ids, selected) => set((state) => {
    const selectedIds = new Set(state.selectedIds)
    for (const id of ids) {
      if (selected) selectedIds.add(id)
      else selectedIds.delete(id)
    }
    return { selectedIds, selectionAnchorId: selected ? ids[0] ?? null : null }
  }),

  clearSelection: () => set({ selectedIds: new Set<string>(), selectionAnchorId: null }),

  batchEmailsWithUndo: async (accountId, action, folderId, ids) => {
    const targets = ids && ids.length > 0 ? [...new Set(ids)] : [...get().selectedIds]
    if (targets.length === 0) return null
    set({ actionError: null })
    try {
      // The route refuses more than EMAIL_BATCH_MAX_MESSAGES ids, so a cross-page selection travels
      // as several requests; a failure part-way leaves the chunks already applied in place. Each
      // chunk returns its own undo token and the server restores every token in one transaction.
      let updated = 0
      const undoTokens: string[] = []
      for (let offset = 0; offset < targets.length; offset += EMAIL_BATCH_MAX_MESSAGES) {
        const chunk = targets.slice(offset, offset + EMAIL_BATCH_MAX_MESSAGES)
        const result = await api.email.batchEmails(accountId, folderId ? { ids: chunk, action, folderId } : { ids: chunk, action })
        updated += result.updated
        if (result.undoToken) undoTokens.push(result.undoToken)
      }
      set({ selectedIds: new Set<string>(), selectionAnchorId: null })
      await get().refresh()
      return { updated, undoTokens }
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return null
    }
  },

  batchEmails: async (accountId, action, folderId, ids) => (await get().batchEmailsWithUndo(accountId, action, folderId, ids)) !== null,

  undoEmails: async (accountId, tokens) => {
    if (tokens.length === 0) return false
    set({ actionError: null })
    try {
      const result = await api.email.undoEmails(accountId, { tokens: [...new Set(tokens)] })
      await get().refresh()
      return result.restored > 0
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return false
    }
  },

  tagEmails: async (accountId, ids, tagId) => {
    const targets = [...new Set(ids)]
    if (targets.length === 0) return false
    const previousTags = get().tags
    set((state) => ({
      actionError: null,
      tags: state.tags.map((tag) => tag.id === tagId ? { ...tag, count: tag.count + targets.length } : tag),
    }))
    let result: EmailBatchOrganizeResult
    try {
      result = await runBatchOrganize(accountId, { ids: targets, action: 'tag', tagId })
    } catch (reason) {
      set({ tags: previousTags, actionError: emailErrorText(reason) })
      return false
    }
    const failed = result.failedIds
    set({
      selectedIds: failed.length > 0 ? new Set(failed) : new Set<string>(),
      selectionAnchorId: failed[0] ?? null,
      actionError: failed.length > 0 ? t('email.batch.partial_failed', { count: failed.length }) : null,
    })
    try {
      await get().loadTags(accountId, { silent: true })
      await get().refresh()
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
    }
    return failed.length === 0
  },

  setEmailsImportant: async (accountId, ids, important) => {
    const targets = [...new Set(ids)]
    if (targets.length === 0) return false
    const targetSet = new Set(targets)
    const previous = new Map<string, boolean | undefined>()
    const state = get()
    for (const entry of [...state.messages, ...state.trash, ...state.thread, ...(state.selectedMessage ? [state.selectedMessage] : [])]) {
      if (targetSet.has(entry.id) && !previous.has(entry.id)) previous.set(entry.id, entry.important)
    }
    set({
      actionError: null,
      messages: patchSummaries(state.messages, targetSet, { important }),
      trash: patchSummaries(state.trash, targetSet, { important }),
      thread: patchSummaries(state.thread, targetSet, { important }),
      selectedMessage: state.selectedId && targetSet.has(state.selectedId)
        ? { ...state.selectedMessage, important }
        : state.selectedMessage,
    })
    let result: EmailBatchOrganizeResult
    try {
      result = await runBatchOrganize(accountId, { ids: targets, action: important ? 'important' : 'unimportant' })
    } catch (reason) {
      set((current) => {
        const restore = <T extends EmailSummary>(list: readonly T[]): T[] =>
          list.map((entry) => previous.has(entry.id) ? { ...entry, important: previous.get(entry.id) } : entry)
        return {
          messages: restore(current.messages),
          trash: restore(current.trash),
          thread: restore(current.thread),
          selectedMessage: current.selectedMessage && previous.has(current.selectedMessage.id)
            ? { ...current.selectedMessage, important: previous.get(current.selectedMessage.id) }
            : current.selectedMessage,
          actionError: emailErrorText(reason),
        }
      })
      return false
    }
    const failed = result.failedIds
    set({
      selectedIds: failed.length > 0 ? new Set(failed) : new Set<string>(),
      selectionAnchorId: failed[0] ?? null,
      actionError: failed.length > 0 ? t('email.batch.partial_failed', { count: failed.length }) : null,
    })
    try {
      await get().refresh()
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
    }
    return failed.length === 0
  },

  snoozeEmails: async (accountId, ids, until) => {
    const targets = [...new Set(ids)]
    if (targets.length === 0) return false
    const targetSet = new Set(targets)
    const state = get()
    const previous = new Map<string, string | null | undefined>()
    for (const entry of [...state.messages, ...state.trash, ...state.thread, ...(state.selectedMessage ? [state.selectedMessage] : [])]) {
      if (targetSet.has(entry.id) && !previous.has(entry.id)) previous.set(entry.id, entry.snoozedUntil)
    }
    set({
      actionError: null,
      messages: patchSummaries(state.messages, targetSet, { snoozedUntil: until }),
      trash: patchSummaries(state.trash, targetSet, { snoozedUntil: until }),
      thread: patchSummaries(state.thread, targetSet, { snoozedUntil: until }),
      selectedMessage: state.selectedId && targetSet.has(state.selectedId)
        ? { ...state.selectedMessage, snoozedUntil: until }
        : state.selectedMessage,
    })
    let result: EmailBatchOrganizeResult
    try {
      result = await runBatchOrganize(accountId, { ids: targets, action: 'snooze', until })
    } catch (reason) {
      set((current) => {
        const restore = <T extends EmailSummary>(list: readonly T[]): T[] =>
          list.map((entry) => previous.has(entry.id) ? { ...entry, snoozedUntil: previous.get(entry.id) } : entry)
        return {
          messages: restore(current.messages),
          trash: restore(current.trash),
          thread: restore(current.thread),
          selectedMessage: current.selectedMessage && previous.has(current.selectedMessage.id)
            ? { ...current.selectedMessage, snoozedUntil: previous.get(current.selectedMessage.id) }
            : current.selectedMessage,
          actionError: emailErrorText(reason),
        }
      })
      return false
    }
    const failed = result.failedIds
    set({
      selectedIds: failed.length > 0 ? new Set(failed) : new Set<string>(),
      selectionAnchorId: failed[0] ?? null,
      actionError: failed.length > 0 ? t('email.batch.partial_failed', { count: failed.length }) : null,
    })
    try {
      await get().refresh()
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
    }
    return failed.length === 0
  },

  collectMatchingIds: async (accountId, limit) => {
    const state = get()
    if (state.accountId !== accountId) {
      throw new Error('The selection changed while resolving matching messages')
    }
    const scope = state.listMode === 'search'
      ? { mode: 'search' as const, query: state.searchQuery }
      : {
          mode: 'folder' as const,
          folderId: state.folderId ?? 'inbox',
          readFilter: state.readFilter,
          focusFilter: state.focusFilter,
          threaded: normalizeEmailInbox(state.accounts.find((entry) => entry.id === accountId)?.settings).threadView,
        }
    return api.email.matchEmails(accountId, { scope, limit })
  },

  markThreadRead: async (accountId, message) => {
    const state = get()
    const threadId = message.threadId
    const ids = new Set(state.thread.map((entry) => entry.id))
    ids.add(message.id)
    const matches = (entry: EmailSummary): boolean => ids.has(entry.id) || (Boolean(threadId) && entry.threadId === threadId)
    const listed = state.messages.filter((entry) => matches(entry) && !entry.read)
    const unread = state.thread.some((entry) => !entry.read) || !message.read
    if (listed.length === 0 && !unread) return true
    const targetId = threadId ?? message.id
    const version = beginMutation(accountId, targetId)
    const previousRead = new Map<string, boolean>()
    for (const entry of [...state.messages, ...state.thread, ...(state.selectedMessage ? [state.selectedMessage] : [])]) {
      if (ids.has(entry.id)) previousRead.set(entry.id, entry.read)
    }
    const delta = Math.max(listed.length, !message.read ? 1 : 0)
    set({
      messages: state.messages.map((entry) => matches(entry) ? { ...entry, read: true } : entry),
      thread: state.thread.map((entry) => ({ ...entry, read: true })),
      selectedMessage: state.selectedMessage ? { ...state.selectedMessage, read: true } : null,
      folders: adjustFolderUnread(state.folders, message.folderId, -delta),
    })
    try {
      if (threadId) await api.email.markThreadRead(accountId, threadId)
      else await api.email.updateEmail(accountId, message.id, { read: true })
      return true
    } catch (reason) {
      if (isCurrentMutation(accountId, targetId, version)) {
        set((current) => ({
          messages: current.messages.map((entry) => previousRead.has(entry.id) ? { ...entry, read: previousRead.get(entry.id)! } : entry),
          thread: current.thread.map((entry) => previousRead.has(entry.id) ? { ...entry, read: previousRead.get(entry.id)! } : entry),
          selectedMessage: current.selectedMessage && previousRead.has(current.selectedMessage.id)
            ? { ...current.selectedMessage, read: previousRead.get(current.selectedMessage.id)! }
            : current.selectedMessage,
          folders: adjustFolderUnread(current.folders, message.folderId, delta),
          actionError: emailErrorText(reason),
        }))
      }
      return false
    }
  },

  setRead: async (accountId, messageId, read) => {
    const state = get()
    const summary = findSummary(state, messageId)
    if (!summary || summary.read === read) return true
    const version = beginMutation(accountId, messageId)
    const delta = read ? -1 : 1
    set({
      messages: updateSummary(state.messages, messageId, { read }),
      trash: updateSummary(state.trash, messageId, { read }),
      thread: updateThread(state.thread, messageId, { read }),
      selectedMessage: state.selectedMessage?.id === messageId
        ? { ...state.selectedMessage, read }
        : state.selectedMessage,
      folders: adjustFolderUnread(state.folders, summary.folderId, delta),
    })
    try {
      const updated = await api.email.updateEmail(accountId, messageId, { read })
      if (isCurrentMutation(accountId, messageId, version)) {
        set({
          messages: updateSummary(get().messages, messageId, { read: updated.read }),
          trash: updateSummary(get().trash, messageId, { read: updated.read }),
          thread: updateThread(get().thread, messageId, { read: updated.read }),
        })
      }
      return true
    } catch (reason) {
      if (isCurrentMutation(accountId, messageId, version)) {
        set((current) => ({
          messages: updateSummary(current.messages, messageId, { read: summary.read }),
          trash: updateSummary(current.trash, messageId, { read: summary.read }),
          thread: updateThread(current.thread, messageId, { read: summary.read }),
          selectedMessage: current.selectedMessage?.id === messageId
            ? { ...current.selectedMessage, read: summary.read }
            : current.selectedMessage,
          folders: adjustFolderUnread(current.folders, summary.folderId, -delta),
          actionError: emailErrorText(reason),
        }))
      }
      return false
    }
  },

  toggleStar: async (accountId, messageId) => {
    const state = get()
    const summary = findSummary(state, messageId)
    if (!summary) return false
    const starred = !summary.starred
    const version = beginMutation(accountId, messageId)
    set({
      messages: updateSummary(state.messages, messageId, { starred }),
      trash: updateSummary(state.trash, messageId, { starred }),
      thread: updateThread(state.thread, messageId, { starred }),
      selectedMessage: state.selectedMessage?.id === messageId
        ? { ...state.selectedMessage, starred }
        : state.selectedMessage,
    })
    try {
      const updated = await api.email.updateEmail(accountId, messageId, { starred })
      if (isCurrentMutation(accountId, messageId, version)) {
        set({
          messages: updateSummary(get().messages, messageId, { starred: updated.starred }),
          trash: updateSummary(get().trash, messageId, { starred: updated.starred }),
          thread: updateThread(get().thread, messageId, { starred: updated.starred }),
        })
      }
      return true
    } catch (reason) {
      if (isCurrentMutation(accountId, messageId, version)) {
        set((current) => ({
          messages: updateSummary(current.messages, messageId, { starred: summary.starred }),
          trash: updateSummary(current.trash, messageId, { starred: summary.starred }),
          thread: updateThread(current.thread, messageId, { starred: summary.starred }),
          selectedMessage: current.selectedMessage?.id === messageId
            ? { ...current.selectedMessage, starred: summary.starred }
            : current.selectedMessage,
          actionError: emailErrorText(reason),
        }))
      }
      return false
    }
  },

  toggleImportant: async (accountId, messageId) => {
    const state = get()
    const summary = findSummary(state, messageId)
    if (!summary) return false
    const important = !summary.important
    const version = beginMutation(accountId, messageId)
    set({
      messages: updateSummary(state.messages, messageId, { important }),
      trash: updateSummary(state.trash, messageId, { important }),
      thread: updateThread(state.thread, messageId, { important }),
      selectedMessage: state.selectedMessage?.id === messageId
        ? { ...state.selectedMessage, important }
        : state.selectedMessage,
    })
    try {
      const updated = await api.email.updateEmail(accountId, messageId, { important })
      if (!isCurrentMutation(accountId, messageId, version)) return true
      set({
        messages: updateSummary(get().messages, messageId, { important: updated.important }),
        trash: updateSummary(get().trash, messageId, { important: updated.important }),
        thread: updateThread(get().thread, messageId, { important: updated.important }),
        actionError: null,
      })
      if (get().listMode === 'search' && parseEmailSearchQuery(get().searchQuery).important === true) {
        await get().refresh()
      }
      return true
    } catch (reason) {
      if (isCurrentMutation(accountId, messageId, version)) {
        set((current) => ({
          messages: updateSummary(current.messages, messageId, { important: summary.important }),
          trash: updateSummary(current.trash, messageId, { important: summary.important }),
          thread: updateThread(current.thread, messageId, { important: summary.important }),
          selectedMessage: current.selectedMessage?.id === messageId
            ? { ...current.selectedMessage, important: summary.important }
            : current.selectedMessage,
          actionError: emailErrorText(reason),
        }))
      }
      return false
    }
  },

  setFocused: async (accountId, messageId, focused) => {
    const state = get()
    const summary = findSummary(state, messageId)
    if (!summary || summary.focused === focused) return true
    const version = beginMutation(accountId, messageId)
    set({
      messages: updateSummary(state.messages, messageId, { focused }),
      trash: updateSummary(state.trash, messageId, { focused }),
      thread: updateThread(state.thread, messageId, { focused }),
      selectedMessage: state.selectedMessage?.id === messageId
        ? { ...state.selectedMessage, focused }
        : state.selectedMessage,
    })
    try {
      const updated = await api.email.updateEmail(accountId, messageId, { focused })
      if (!isCurrentMutation(accountId, messageId, version)) return true
      set({
        messages: updateSummary(get().messages, messageId, { focused: updated.focused }),
        trash: updateSummary(get().trash, messageId, { focused: updated.focused }),
        thread: updateThread(get().thread, messageId, { focused: updated.focused }),
        actionError: null,
      })
      await get().refresh()
      return true
    } catch (reason) {
      if (isCurrentMutation(accountId, messageId, version)) {
        set((current) => ({
          messages: updateSummary(current.messages, messageId, { focused: summary.focused }),
          trash: updateSummary(current.trash, messageId, { focused: summary.focused }),
          thread: updateThread(current.thread, messageId, { focused: summary.focused }),
          selectedMessage: current.selectedMessage?.id === messageId
            ? { ...current.selectedMessage, focused: summary.focused }
            : current.selectedMessage,
          actionError: emailErrorText(reason),
        }))
      }
      return false
    }
  },

  muteThread: async (accountId, threadId, muted) => {
    const state = get()
    const version = beginMutation(accountId, threadId)
    const previousMuted = new Map<string, boolean>()
    for (const entry of [...state.messages, ...state.trash, ...state.thread, ...(state.selectedMessage ? [state.selectedMessage] : [])]) {
      if (entry.threadId === threadId) previousMuted.set(entry.id, Boolean(entry.muted))
    }
    const apply = <T extends EmailSummary>(list: T[]): T[] =>
      list.map((entry) => entry.threadId === threadId ? { ...entry, muted } : entry)
    set({
      messages: apply(state.messages),
      trash: apply(state.trash),
      thread: apply(state.thread),
      selectedMessage: state.selectedMessage?.threadId === threadId
        ? { ...state.selectedMessage, muted }
        : state.selectedMessage,
    })
    try {
      await api.email.muteThread(accountId, threadId, muted)
      if (!isCurrentMutation(accountId, threadId, version)) return true
      await get().refresh()
      return true
    } catch (reason) {
      if (isCurrentMutation(accountId, threadId, version)) {
        const restore = <T extends EmailSummary>(list: T[]): T[] =>
          list.map((entry) => previousMuted.has(entry.id) ? { ...entry, muted: previousMuted.get(entry.id)! } : entry)
        set((current) => ({
          messages: restore(current.messages),
          trash: restore(current.trash),
          thread: restore(current.thread),
          selectedMessage: current.selectedMessage && previousMuted.has(current.selectedMessage.id)
            ? { ...current.selectedMessage, muted: previousMuted.get(current.selectedMessage.id)! }
            : current.selectedMessage,
          actionError: emailErrorText(reason),
        }))
      }
      return false
    }
  },

  setFollowUp: async (accountId, messageId, at) => {
    set({ actionError: null })
    try {
      const updated = await api.email.setFollowUp(accountId, messageId, at)
      const patch = { important: updated.important, followUpAt: updated.followUpAt }
      set((state) => ({
        messages: updateSummary(state.messages, messageId, patch),
        trash: updateSummary(state.trash, messageId, patch),
        thread: updateThread(state.thread, messageId, patch),
        selectedMessage: state.selectedMessage?.id === messageId
          ? { ...state.selectedMessage, ...patch }
          : state.selectedMessage,
      }))
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return false
    }
    await get().refresh()
    return true
  },

  moveMessage: async (accountId, messageId, folderId) => {
    const state = get()
    const summary = findSummary(state, messageId)
    if (!summary) return false
    if (summary.folderId === folderId) return true
    const version = ++emailSequences.structuralMutation
    const removeFromList = state.listMode === 'folder' && state.folderId === summary.folderId
    const clearsSelection = state.selectedId === messageId
      || state.thread.some((entry) => entry.id === messageId)
    set({
      messages: removeFromList
        ? state.messages.filter((entry) => entry.id !== messageId)
        : state.messages,
      total: removeFromList ? Math.max(0, state.total - 1) : state.total,
      selectedId: clearsSelection ? null : state.selectedId,
      selectedMessage: clearsSelection ? null : state.selectedMessage,
      selectedStatus: clearsSelection ? 'idle' : state.selectedStatus,
      selectedError: clearsSelection ? null : state.selectedError,
      thread: clearsSelection ? [] : state.thread,
      threadStatus: clearsSelection ? 'idle' : state.threadStatus,
      threadError: clearsSelection ? null : state.threadError,
      selectedIds: new Set([...state.selectedIds].filter((id) => id !== messageId)),
      selectionAnchorId: state.selectionAnchorId === messageId ? null : state.selectionAnchorId,
      folders: adjustFolderUnread(
        adjustFolderUnread(state.folders, summary.folderId, summary.read ? 0 : -1),
        folderId,
        summary.read ? 0 : 1,
      ),
    })
    try {
      await api.email.moveEmail(accountId, messageId, folderId)
      return true
    } catch (reason) {
      if (get().accountId === accountId && version === emailSequences.structuralMutation) {
        set({ actionError: emailErrorText(reason) })
        await get().refresh()
      }
      return false
    }
  },

  deleteMessage: async (accountId, messageId, permanent = false) => {
    const state = get()
    const summary = findSummary(state, messageId)
    if (!summary) return false
    const version = ++emailSequences.structuralMutation
    const clearsSelection = state.selectedId === messageId
      || state.thread.some((entry) => entry.id === messageId)
    const inTrashList = state.trash.some((entry) => entry.id === messageId)
    const inMessageList = state.messages.some((entry) => entry.id === messageId)
    set({
      messages: state.messages.filter((entry) => entry.id !== messageId),
      total: inMessageList ? Math.max(0, state.total - 1) : state.total,
      trash: state.trash.filter((entry) => entry.id !== messageId),
      trashTotal: inTrashList ? Math.max(0, state.trashTotal - 1) : state.trashTotal,
      selectedId: clearsSelection ? null : state.selectedId,
      selectedMessage: clearsSelection ? null : state.selectedMessage,
      selectedStatus: clearsSelection ? 'idle' : state.selectedStatus,
      selectedError: clearsSelection ? null : state.selectedError,
      thread: clearsSelection ? [] : state.thread,
      threadStatus: clearsSelection ? 'idle' : state.threadStatus,
      threadError: clearsSelection ? null : state.threadError,
      selectedIds: new Set([...state.selectedIds].filter((id) => id !== messageId)),
      selectionAnchorId: state.selectionAnchorId === messageId ? null : state.selectionAnchorId,
      folders: permanent || summary.read
        ? state.folders
        : adjustFolderUnread(state.folders, summary.folderId, -1),
    })
    try {
      await api.email.deleteEmail(accountId, messageId, permanent)
      return true
    } catch (reason) {
      if (get().accountId === accountId && version === emailSequences.structuralMutation) {
        set({ actionError: emailErrorText(reason) })
        await get().refresh()
      }
      return false
    }
  },

  snoozeMessage: async (accountId, messageId, until) => {
    set({ actionError: null })
    try {
      await api.email.snoozeEmail(accountId, messageId, until)
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return false
    }
    await get().refresh()
    return true
  },

  unsnoozeMessage: async (accountId, messageId) => {
    set({ actionError: null })
    try {
      await api.email.unsnoozeEmail(accountId, messageId)
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return false
    }
    await get().refresh()
    return true
  },

  retrySend: async (accountId, messageId) => {
    try {
      const result = await api.email.retrySend(accountId, messageId)
      if (result.status === 'failed') {
        set({ actionError: result.error ?? t('email.errors.send_failed') })
        return false
      }
      set((state) => ({
        messages: updateSummary(state.messages, messageId, { deliveryStatus: result.status }),
        actionError: null,
      }))
      await get().refresh()
      return true
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return false
    }
  },
  }
}
