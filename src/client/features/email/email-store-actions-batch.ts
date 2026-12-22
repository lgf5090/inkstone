import type { EmailBatchOrganizeInput, EmailBatchOrganizeResult, EmailSummary } from '@shared/email/model'
import { EMAIL_BATCH_MAX_MESSAGES, EMAIL_BATCH_ORGANIZE_MAX_MESSAGES } from '@shared/email/model'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { emailErrorText } from './errors'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'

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

export function createEmailBatchActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'batchEmails' | 'batchEmailsWithUndo' | 'undoEmails' | 'tagEmails' | 'setEmailsImportant' | 'snoozeEmails'> {
  return {
    batchEmailsWithUndo: async (accountId, action, folderId, ids) => {
      const targets = ids && ids.length > 0 ? [...new Set(ids)] : [...get().selectedIds]
      if (targets.length === 0) return null
      set({ actionError: null })
      try {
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
        selectedMessage: state.selectedMessage && state.selectedId && targetSet.has(state.selectedId)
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
        selectedMessage: state.selectedMessage && state.selectedId && targetSet.has(state.selectedId)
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
  }
}