
import { inknoteApi } from './api'
import type { InknoteNoteResponse } from '@shared/inknote/api'
import { deleteCachedNote, readCachedNote, saveCachedNote } from './offline-library'
import type { InknoteState } from './store-types'
import { message, updateLibraryNote } from './inknote-store-support'
import type { InknoteActionContext } from './inknote-actions-context'

/** Build one domain slice of the Inknote client store. */
export function createInknoteNoteActions(ctx: InknoteActionContext): Pick<InknoteState, 'openNote' | 'closeNote' | 'closeTab' | 'createNote' | 'updateNoteMeta' | 'patchNotesMeta' | 'deleteNote' | 'restoreNote' | 'purgeNote' | 'duplicateNote'> {
  const { set, get, dirtyPages, cacheUserId, isOfflineError, runAction, cacheOpenNoteAssets, cacheCurrentNote, cacheCurrentLibrary, readDrafts, currentSnapshot, pushEntry } = ctx
  return {
    async openNote(id, pageIndex = 0) {
      await get().saveAll()
      set({ opening: true, error: null })
      let response: InknoteNoteResponse
      let offline = false
      try {
        response = await inknoteApi.note(id, 'all')
      } catch (error) {
        const userId = cacheUserId()
        let cached: InknoteNoteResponse | undefined
        try {
          cached = isOfflineError(error) && userId ? await readCachedNote(userId, id) : undefined
        } catch {
          set({ opening: false, error: message(error) })
          return
        }
        if (!cached) {
          set({ opening: false, error: message(error) })
          return
        }
        response = cached
        offline = true
      }
      const index = Math.min(Math.max(0, pageIndex), Math.max(0, response.pages.length - 1))
      const drafts = await readDrafts(id, response.pages)
      set((state) => ({
        note: response.note,
        pages: response.pages,
        activePageId: response.pages[index]?.id ?? null,
        activePageIndex: index,
        tabs: state.tabs.includes(id) ? state.tabs : [id, ...state.tabs].slice(0, 20),
        opening: false,
        contentVersion: state.contentVersion + 1,
        conflicts: {},
        drafts,
        undoStack: [],
        redoStack: [],
        saveState: offline ? 'offline' : 'saved',
      }))
      const userId = cacheUserId()
      if (!offline && userId) {
        try {
          await saveCachedNote(userId, id, response)
          await cacheOpenNoteAssets(response)
          set({ offlineCacheError: false })
        } catch (error) {
          console.warn('[inkstone] Could not complete the offline Inknote copy:', error)
          set({ offlineCacheError: true })
        }
      }
    },
    closeNote() {
      void (async () => {
        await get().saveAll()
        await cacheCurrentNote().catch((error) => {
          console.warn('[inkstone] Could not cache the closed Inknote note:', error)
          set({ offlineCacheError: true })
        })
        dirtyPages.clear()
        set({ note: null, pages: [], activePageId: null, activePageIndex: 0, conflicts: {}, drafts: {}, undoStack: [], redoStack: [] })
      })()
    },
    closeTab(id) {
      const tabs = get().tabs.filter((tab) => tab !== id)
      set({ tabs })
      if (get().note?.id !== id) return
      const next = tabs[0]
      if (next) { void get().openNote(next); return }
      void (async () => {
        await get().saveAll()
        await cacheCurrentNote().catch((error) => {
          console.warn('[inkstone] Could not cache the closed Inknote note:', error)
          set({ offlineCacheError: true })
        })
        dirtyPages.clear()
        set({ note: null, pages: [], activePageId: null, activePageIndex: 0, conflicts: {}, drafts: {}, undoStack: [], redoStack: [] })
      })()
    },
    async createNote(notebookId, title) {
      const library = get().library
      const target = notebookId ?? library?.notebooks[0]?.id
      if (!target) { set({ error: 'Create a notebook first' }); return null }
      // Open notes must land on disk before the state switches to another note: a pending debounce
      // timer or an in-flight save would otherwise resolve against the new note id and drop the edit.
      await get().saveAll()
      dirtyPages.clear()
      try {
        const settings = library?.settings
        const size = settings?.defaultPageSize === 'wide' ? { pageWidth: 1056, pageHeight: 816 } : {}
        const response = await inknoteApi.createNote({
          notebookId: target,
          title: title ?? new Date().toLocaleString(),
          ...(settings?.defaultPaper ? { paper: settings.defaultPaper } : {}),
          ...size,
        })
        set((state) => ({
          library: state.library ? { ...state.library, notes: [response.note, ...state.library.notes] } : state.library,
          note: response.note,
          pages: response.pages,
          activePageId: response.pages[0]?.id ?? null,
          activePageIndex: 0,
          tabs: [response.note.id, ...state.tabs].slice(0, 20),
          contentVersion: state.contentVersion + 1,
          saveState: 'saved',
          saveError: null,
          conflicts: {},
          drafts: {},
          undoStack: [],
          redoStack: [],
        }))
        await Promise.all([cacheCurrentNote(), cacheCurrentLibrary()]).catch((error) => {
          console.warn('[inkstone] Could not cache the new Inknote note:', error)
          set({ offlineCacheError: true })
        })
        return response.note.id
      } catch (error) {
        set({ error: message(error) })
        return null
      }
    },
    async updateNoteMeta(patch) {
      const { note } = get()
      if (!note) return false
      const undoable = patch.paper !== undefined || patch.pageWidth !== undefined || patch.pageHeight !== undefined
      const before = undoable ? currentSnapshot() : null
      try {
        const next = await inknoteApi.updateNote(note.id, {
          ...patch,
          paper: patch.paper as unknown,
          baseRev: note.rev,
        })
        set((state) => ({
          note: next,
          library: updateLibraryNote(state.library, next),
        }))
        await Promise.all([cacheCurrentNote(), cacheCurrentLibrary()]).catch((error) => {
          console.warn('[inkstone] Could not cache Inknote metadata:', error)
          set({ offlineCacheError: true })
        })
        if (before && undoable) {
          const after = currentSnapshot()
          if (after) pushEntry({ kind: 'note', before, after, label: 'page-style' })
        }
        return true
      } catch (error) {
        set({ error: message(error) })
        return false
      }
    },
    async patchNotesMeta(ids, patch) {
      const notes = get().library?.notes ?? []
      let changed = 0
      let failed = 0
      for (const id of ids) {
        const meta = notes.find((entry) => entry.id === id)
        if (!meta) continue
        try {
          const next = await inknoteApi.updateNote(id, { ...patch, baseRev: meta.rev })
          set((state) => ({
            library: state.library ? { ...state.library, notes: state.library.notes.map((entry) => entry.id === id ? next : entry) } : null,
            ...(state.note?.id === id ? { note: next } : {}),
          }))
          changed += 1
        } catch {
          // A batch reports one count for every note it could not change; the caller shows it.
          failed += 1
        }
      }
      return { changed, failed }
    },
    async deleteNote(id) {
      return await runAction(false, async () => {
        await inknoteApi.deleteNote(id)
        set((state) => ({
          library: state.library ? { ...state.library, notes: state.library.notes.filter((entry) => entry.id !== id) } : null,
          tabs: state.tabs.filter((tab) => tab !== id),
          ...(state.note?.id === id ? { note: null, pages: [], activePageId: null, activePageIndex: 0, undoStack: [], redoStack: [] } : {}),
        }))
        await cacheCurrentLibrary().catch((error) => {
          console.warn('[inkstone] Could not update the offline Inknote library:', error)
          set({ offlineCacheError: true })
        })
        return true
      })
    },
    async restoreNote(id) {
      return await runAction(false, async () => {
        await inknoteApi.restoreNote(id)
        await get().refreshLibrary()
        return true
      })
    },
    async purgeNote(id) {
      return await runAction(false, async () => {
        await inknoteApi.purgeNote(id)
        set((state) => ({
          library: state.library ? { ...state.library, notes: state.library.notes.filter((entry) => entry.id !== id) } : null,
          tabs: state.tabs.filter((tab) => tab !== id),
        }))
        const userId = cacheUserId()
        try {
          if (userId) await deleteCachedNote(userId, id)
          await cacheCurrentLibrary()
        } catch (error) {
          console.warn('[inkstone] Could not remove the purged Inknote note from the offline copy:', error)
          set({ offlineCacheError: true })
        }
        return true
      })
    },
    async duplicateNote(id) {
      return await runAction<string | null>(null, async () => {
        // The server copies what is stored; flushing first both preserves pending edits of the open
        // note and guarantees the duplicate includes the very latest stroke.
        await get().saveAll()
        dirtyPages.clear()
        const response = await inknoteApi.duplicateNote(id)
        set((state) => ({
          library: state.library ? { ...state.library, notes: [response.note, ...state.library.notes] } : state.library,
          note: response.note,
          pages: response.pages,
          activePageId: response.pages[0]?.id ?? null,
          activePageIndex: 0,
          tabs: [response.note.id, ...state.tabs].slice(0, 20),
          contentVersion: state.contentVersion + 1,
          saveState: 'saved',
          saveError: null,
          conflicts: {},
          drafts: {},
          undoStack: [],
          redoStack: [],
        }))
        await Promise.all([cacheCurrentNote(), cacheCurrentLibrary()]).catch((error) => {
          console.warn('[inkstone] Could not cache the duplicated Inknote note:', error)
          set({ offlineCacheError: true })
        })
        return response.note.id
      })
    },
  }
}
