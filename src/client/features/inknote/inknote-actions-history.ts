
import { inknoteApi } from './api'
import { deleteInknoteDraft } from './drafts'
import { listPendingPages, readCachedNote, removePendingPage, saveCachedNote } from './offline-library'
import type { InknoteState } from './store-types'
import { message } from './inknote-store-support'
import type { InknoteActionContext } from './inknote-actions-context'

/** Build one domain slice of the Inknote client store. */
let offlineReplay: Promise<void> | null = null

export function createInknoteHistoryActions(ctx: InknoteActionContext): Pick<InknoteState, 'recordContentHistory' | 'undo' | 'redo' | 'clearConflict' | 'restoreDrafts' | 'beginReplay' | 'applyReplayContent' | 'endReplay' | 'replayOfflineDrafts' | 'discardDrafts'> {
  const { set, get, saveTimers, dirtyPages, cacheUserId, isOfflineError, cacheCurrentNote, pushEntry, applyEntry } = ctx
  return {
    recordContentHistory(pageId, before, after, label) {
      if (before === after) return
      pushEntry({ kind: 'content', pageId, before, after, label })
    },
    async undo() {
      if (get().applyingHistory || get().replaying) return
      const entry = get().undoStack[get().undoStack.length - 1]
      if (!entry) return
      const undoStack = get().undoStack.slice(0, -1)
      const redoStack = [...get().redoStack, entry]
      set({ applyingHistory: true })
      try {
        await applyEntry(entry, 'before')
        set({ undoStack, redoStack })
      } catch (error) {
        set({ error: message(error) })
      } finally {
        set({ applyingHistory: false })
      }
    },
    async redo() {
      if (get().applyingHistory || get().replaying) return
      const entry = get().redoStack[get().redoStack.length - 1]
      if (!entry) return
      const redoStack = get().redoStack.slice(0, -1)
      const undoStack = [...get().undoStack, entry]
      set({ applyingHistory: true })
      try {
        await applyEntry(entry, 'after')
        set({ undoStack, redoStack })
      } catch (error) {
        set({ error: message(error) })
      } finally {
        set({ applyingHistory: false })
      }
    },
    clearConflict(pageId) {
      set((state) => {
        const conflicts = { ...state.conflicts }
        delete conflicts[pageId]
        return { conflicts, saveState: 'idle', saveError: null }
      })
    },
    async restoreDrafts() {
      const { note, drafts } = get()
      if (!note) return
      for (const [pageId, draft] of Object.entries(drafts)) {
        get().replacePageContent(pageId, draft.content)
        const saved = await get().savePage(pageId)
        if (!saved) continue
        set((state) => {
          const next = { ...state.drafts }
          delete next[pageId]
          return { drafts: next }
        })
      }
    },
    beginReplay() {
      set({ replaying: true })
    },
    applyReplayContent(pageId, content) {
      set((state) => ({
        pages: state.pages.map((page) => page.id === pageId ? { ...page, content } : page),
        contentVersion: state.contentVersion + 1,
      }))
    },
    endReplay(snapshot) {
      set((state) => ({
        replaying: false,
        pages: state.pages.map((page) => snapshot.has(page.id) ? { ...page, content: snapshot.get(page.id)! } : page),
        contentVersion: state.contentVersion + 1,
      }))
    },
    async replayOfflineDrafts() {
      if (offlineReplay) return offlineReplay
      offlineReplay = (async () => {
        const userId = cacheUserId()
        if (!userId) return
        const pending = await listPendingPages(userId)
        for (const entry of pending) {
          try {
            const page = await inknoteApi.createPage(entry.noteId, {
              id: entry.id,
              ...(entry.afterPageId ? { afterPageId: entry.afterPageId } : {}),
            })
            await removePendingPage(userId, entry.id)
            if (get().note?.id === entry.noteId) {
              set((state) => ({
                pages: state.pages.map((current) => current.id === page.id
                  ? { ...current, rev: page.rev, updatedAt: page.updatedAt, position: page.position }
                  : current),
                note: state.note ? { ...state.note, pageCount: Math.max(state.note.pageCount, state.pages.length) } : null,
              }))
              await cacheCurrentNote()
            } else {
              const cached = await readCachedNote(userId, entry.noteId)
              if (cached) {
                await saveCachedNote(userId, entry.noteId, {
                  ...cached,
                  note: { ...cached.note, pageCount: Math.max(cached.note.pageCount, cached.pages.length + 1) },
                  pages: cached.pages.some((current) => current.id === page.id)
                    ? cached.pages.map((current) => current.id === page.id ? page : current)
                    : [...cached.pages, page].sort((a, b) => a.position - b.position),
                })
              }
            }
          } catch (error) {
            if (isOfflineError(error)) break
            set({ error: message(error) })
          }
        }
        const { note, drafts } = get()
        if (!note) return
        for (const [pageId, draft] of Object.entries(drafts)) {
          if (get().conflicts[pageId]) continue
          get().replacePageContent(pageId, draft.content)
          const saved = await get().savePage(pageId)
          if (saved) {
            set((state) => {
              const next = { ...state.drafts }
              delete next[pageId]
              return { drafts: next }
            })
          }
        }
      })().catch((error) => {
        set({ error: message(error) })
      }).finally(() => {
        offlineReplay = null
      })
      return offlineReplay
    },
    async discardDrafts() {
      const { note, drafts } = get()
      if (!note || Object.keys(drafts).length === 0) return true
      try {
        const response = await inknoteApi.note(note.id, 'all')
        const serverPages = new Map(response.pages.map((page) => [page.id, page]))
        for (const pageId of Object.keys(drafts)) {
          const timer = saveTimers.get(pageId)
          if (timer) window.clearTimeout(timer)
          saveTimers.delete(pageId)
          dirtyPages.delete(pageId)
          await deleteInknoteDraft(`inknote-draft:${note.id}:${pageId}`)
        }
        set((state) => ({
          pages: state.pages.map((page) => {
            const server = serverPages.get(page.id)
            return server ? { ...page, content: server.content, rev: server.rev, updatedAt: server.updatedAt } : page
          }),
          contentVersion: state.contentVersion + 1,
          drafts: {},
          saveState: 'saved',
          saveError: null,
        }))
        return true
      } catch (error) {
        set({ error: message(error) })
        return false
      }
    },
  }
}
