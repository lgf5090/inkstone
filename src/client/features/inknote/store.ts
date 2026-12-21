/** The Inknote client store: the library, one open note, page saves and optimistic metadata. */
import { create } from 'zustand'
import { inknoteApi } from './api'
import type {
  InknotePage,
  InknotePageContent,
  InknoteSettings,
} from '@shared/inknote/types'
import type { InknoteNoteResponse } from '@shared/inknote/api'
import { emptyPageContent, serializePageContent } from '@shared/inknote/parse'
import { isEmptyPage } from '../../lib/inknote/note-search'
import { samePageOrder } from '../../lib/inknote/history-entry'
import { sanitizeInknoteSettings } from '@shared/inknote/settings'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import { ApiError } from '../../lib/api'
import { t } from '../../lib/i18n'
import { randomLocalId } from '../../lib/random-id'
import { deleteInknoteDraft } from './drafts'
import {
  deleteCachedNote,
  enqueuePendingPage,
  listPendingPages,
  readCachedLibrary,
  readCachedNote,
  removePendingPage,
  saveCachedLibrary,
  saveCachedNote,
} from './offline-library'
import { createCoverManager } from './cover'
import { createAutoBackup } from './auto-backup'
import type { InknoteState } from './store-types'

export type { InknoteSaveState } from './store-types'
import { message, updateLibraryNote } from './inknote-store-support'
import { createInknoteStoreHelpers } from './inknote-store-helpers'

const covers = createCoverManager(
  (noteId, blob) => inknoteApi.uploadAsset(new File([blob], 'cover.jpg', { type: 'image/jpeg' }), 'cover', noteId),
  (noteId, asset) => useInknoteStore.setState((state) => ({
    note: state.note?.id === noteId ? { ...state.note, coverAssetId: asset.id, coverUrl: asset.url } : state.note,
    library: state.library
      ? { ...state.library, notes: state.library.notes.map((entry) => entry.id === noteId ? { ...entry, coverAssetId: asset.id, coverUrl: asset.url } : entry) }
      : state.library,
  })),
)

const autoBackup = createAutoBackup(
  () => inknoteApi.createSnapshot('auto'),
  (backupError, backupRetryAt) => useInknoteStore.setState({ backupError, backupRetryAt }),
  message,
)

export const useInknoteStore = create<InknoteState>((set, get) => {
  let offlineReplay: Promise<void> | null = null
  const {
    saveTimers,
    dirtyPages,
    contentVersions,
    IMAGE_INSERT_MAX_WIDTH,
    IMAGE_INSERT_MAX_HEIGHT,
    cacheUserId,
    isOfflineError,
    runAction,
    cacheAssetUrl,
    cacheOpenNoteAssets,
    cacheCurrentNote,
    cacheCurrentLibrary,
    readDrafts,
    persist,
    scheduleSave,
    flushSettings,
    scheduleSettings,
    currentSnapshot,
    pushEntry,
    applyEntry,
  } = createInknoteStoreHelpers(set, get, { covers, autoBackup })

  return {
    library: null,
    note: null,
    pages: [],
    activePageId: null,
    activePageIndex: 0,
    tabs: [],
    contentVersion: 0,
    saveState: 'idle',
    saveError: null,
    offlineCacheError: false,
    backupError: autoBackup.initialError,
    backupRetryAt: autoBackup.initialRetryAt,
    conflicts: {},
    drafts: {},
    replaying: false,
    undoStack: [],
    redoStack: [],
    applyingHistory: false,
    loading: false,
    opening: false,
    error: null,
    settingsUpdatedAt: 0,
    initialized: false,
    unauthorized: false,

    async bootstrap() {
      if (get().loading) return
      set({ loading: true, error: null, unauthorized: false })
      try {
        const [library, settings, templates] = await Promise.all([
          inknoteApi.library(),
          inknoteApi.settings(),
          inknoteApi.templates(),
        ])
        set({
          library: {
            subjects: library.subjects,
            notebooks: library.notebooks,
            notes: library.notes.map((entry) => contentVersions.has(entry.id) ? { ...entry, contentVersion: contentVersions.get(entry.id) } : entry),
            settings: sanitizeInknoteSettings(settings.config),
            templates: templates.templates,
          },
          settingsUpdatedAt: settings.updatedAt,
          tabs: library.settings.openTabs.filter((id) => library.notes.some((note) => note.id === id)),
          loading: false,
          initialized: true,
          error: null,
        })
        const userId = cacheUserId()
        if (userId) {
          try {
            await saveCachedLibrary(userId, {
              ...library,
              settings: sanitizeInknoteSettings(settings.config),
              templates: templates.templates,
            })
            set({ offlineCacheError: false })
          } catch (error) {
            console.warn('[inkstone] Could not cache the Inknote library:', error)
            set({ offlineCacheError: true })
          }
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          set({ loading: false, initialized: true, unauthorized: true, error: null })
          return
        }
        const userId = cacheUserId()
        let cached: Awaited<ReturnType<typeof readCachedLibrary>>
        try {
          cached = isOfflineError(error) && userId ? await readCachedLibrary(userId) : undefined
        } catch {
          set({ loading: false, initialized: true, error: message(error) })
          return
        }
        if (cached) {
          set({
            library: {
              subjects: cached.subjects,
              notebooks: cached.notebooks,
              notes: cached.notes,
              settings: sanitizeInknoteSettings(cached.settings),
              templates: cached.templates,
            },
            tabs: cached.settings.openTabs.filter((id) => cached.notes.some((note) => note.id === id)),
            loading: false,
            initialized: true,
            error: null,
            saveState: 'offline',
          })
          return
        }
        set({ loading: false, initialized: true, error: message(error) })
      }
    },

    async refreshLibrary() {
      try {
        const library = await inknoteApi.library()
        set((state) => {
          const server = state.note ? library.notes.find((entry) => entry.id === state.note!.id) : undefined
          // A refresh that returned the same revision is not a change to the open note. Keeping the
          // object is what keeps its paper's identity stable, so the canvas's paper effect does not
          // re-fit the zoom every time a background refresh lands.
          const same = state.note !== null && server !== undefined
            && server.rev === state.note.rev
            && server.updatedAt === state.note.updatedAt
          return {
            library: {
              subjects: library.subjects,
              notebooks: library.notebooks,
              notes: library.notes.map((entry) => contentVersions.has(entry.id) ? { ...entry, contentVersion: contentVersions.get(entry.id) } : entry),
              settings: state.library?.settings ?? sanitizeInknoteSettings(library.settings),
              templates: state.library?.templates ?? library.templates,
            },
            note: state.note ? (same ? state.note : server ?? state.note) : null,
          }
        })
        const userId = cacheUserId()
        const current = get().library
        if (userId && current) {
          try {
            await saveCachedLibrary(userId, { ...library, settings: current.settings, templates: current.templates })
          } catch (error) {
            console.warn('[inkstone] Could not refresh the offline Inknote library:', error)
            set({ offlineCacheError: true })
          }
        }
      } catch {
        // A background refresh is allowed to miss; the next save or focus retries it.
      }
    },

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

    setActivePage(id) {
      const index = get().pages.findIndex((page) => page.id === id)
      if (index < 0) return
      void get().savePage(get().activePageId ?? undefined)
      set((state) => ({ activePageId: id, activePageIndex: index, contentVersion: state.contentVersion + 1 }))
    },

    touchPage() {
      const pageId = get().activePageId
      if (pageId) dirtyPages.add(pageId)
      set((state) => ({
        contentVersion: state.contentVersion + 1,
        saveState: state.conflicts[state.activePageId ?? ''] ? 'conflict' : 'pending',
      }))
      if (pageId) scheduleSave(pageId)
    },

    replacePageContent(pageId, content) {
      dirtyPages.add(pageId)
      set((state) => ({
        pages: state.pages.map((page) => page.id === pageId ? { ...page, content } : page),
        contentVersion: state.contentVersion + 1,
      }))
      scheduleSave(pageId)
    },

    async insertImageAsset(noteId, pageId, asset, layerId, sticker) {
      const state = get()
      const page = state.pages.find((entry) => entry.id === pageId)
      if (state.note?.id !== noteId || !page) return false
      const ratio = asset.width && asset.height && asset.width > 0 && asset.height > 0
        ? asset.width / asset.height
        : IMAGE_INSERT_MAX_WIDTH / IMAGE_INSERT_MAX_HEIGHT
      let width = IMAGE_INSERT_MAX_WIDTH
      let height = width / ratio
      if (height > IMAGE_INSERT_MAX_HEIGHT) {
        height = IMAGE_INSERT_MAX_HEIGHT
        width = height * ratio
      }
      const before = serializePageContent(page.content)
      const content: InknotePageContent = {
        ...page.content,
        images: [...page.content.images, {
          id: randomLocalId(),
          x: (1 - width) / 2,
          y: (1 - height) / 2,
          w: width,
          h: height,
          assetId: asset.id,
          url: asset.url,
          rot: 0,
          ...(sticker ? { sticker } : {}),
          ...(layerId ? { layer: layerId } : {}),
        }],
      }
      state.recordContentHistory(pageId, before, serializePageContent(content), 'image')
      state.replacePageContent(pageId, content)
      const saved = await state.savePage(pageId)
      if (saved) {
        try {
          await cacheAssetUrl(asset.url)
        } catch (error) {
          console.warn('[inkstone] Could not cache the inserted Inknote asset:', error)
          set({ offlineCacheError: true })
        }
      }
      return saved
    },

    async appendText(pageId, items) {
      const state = get()
      const page = state.pages.find((entry) => entry.id === pageId)
      if (!page || items.length === 0) return false
      const before = serializePageContent(page.content)
      const content: InknotePageContent = { ...page.content, texts: [...page.content.texts, ...items] }
      state.recordContentHistory(pageId, before, serializePageContent(content), 'assistant')
      state.replacePageContent(pageId, content)
      return await state.savePage(pageId)
    },

    async savePage(pageId) {
      if (get().replaying) return true
      const target = pageId ?? get().activePageId
      if (!target) return true
      const timer = saveTimers.get(target)
      if (timer) { window.clearTimeout(timer); saveTimers.delete(target) }
      return persist(target)
    },

    async saveAll() {
      for (const timer of saveTimers.values()) window.clearTimeout(timer)
      saveTimers.clear()
      await flushSettings()
      const ids = [...dirtyPages]
      let saved = true
      for (const id of ids) {
        if (!await persist(id)) saved = false
      }
      return saved
    },

    async retryAutoSnapshot() {
      await autoBackup.retry()
      return !get().backupError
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

    async createSubject(name) {
      return await runAction(false, async () => {
        await inknoteApi.createSubject({ name })
        await get().refreshLibrary()
        return true
      })
    },
    async updateSubject(id, patch) {
      return await runAction(false, async () => {
        await inknoteApi.updateSubject(id, patch)
        await get().refreshLibrary()
        return true
      })
    },
    async deleteSubject(id) {
      return await runAction(false, async () => {
        await inknoteApi.deleteSubject(id)
        await get().refreshLibrary()
        return true
      })
    },
    async createNotebook(subjectId, name, coverColor, emoji) {
      return await runAction(false, async () => {
        await inknoteApi.createNotebook({ subjectId, name, coverColor, emoji })
        await get().refreshLibrary()
        return true
      })
    },
    async updateNotebook(id, patch) {
      return await runAction(false, async () => {
        await inknoteApi.updateNotebook(id, patch)
        await get().refreshLibrary()
        return true
      })
    },
    async deleteNotebook(id) {
      return await runAction(false, async () => {
        await inknoteApi.deleteNotebook(id)
        await get().refreshLibrary()
        return true
      })
    },

    async createPage(afterPageId) {
      const note = get().note
      if (!note) return
      const before = currentSnapshot()
      await get().saveAll()
      let page: InknotePage
      let createdOffline = false
      try {
        page = await inknoteApi.createPage(note.id, afterPageId ? { afterPageId } : {})
      } catch (error) {
        const userId = cacheUserId()
        if (!isOfflineError(error) || !userId) {
          set({ error: message(error) })
          return
        }
        const position = afterPageId
          ? get().pages.findIndex((entry) => entry.id === afterPageId) + 1
          : get().pages.length
        page = {
          id: randomLocalId().slice(0, 26),
          position: Math.max(0, position),
          rev: 1,
          updatedAt: Date.now(),
          content: emptyPageContent(),
        }
        try {
          await enqueuePendingPage(userId, {
            id: page.id,
            noteId: note.id,
            afterPageId: afterPageId ?? null,
            createdAt: page.updatedAt,
          })
        } catch (cacheError) {
          set({ error: message(cacheError) })
          return
        }
        createdOffline = true
      }
      const pages = [...get().pages]
      const index = pages.findIndex((entry) => entry.id === page.id)
      if (index < 0) pages.splice(Math.min(pages.length, (afterPageId ? pages.findIndex((entry) => entry.id === afterPageId) + 1 : pages.length)), 0, page)
      const next = pages.map((entry, position) => ({ ...entry, position }))
      set((state) => ({
        pages: next,
        note: state.note ? { ...state.note, pageCount: next.length } : null,
        activePageId: page.id,
        activePageIndex: next.findIndex((entry) => entry.id === page.id),
        contentVersion: state.contentVersion + 1,
        saveState: createdOffline ? 'offline' : 'saved',
      }))
      await Promise.all([cacheCurrentNote(), cacheCurrentLibrary()]).catch((error) => {
        console.warn('[inkstone] Could not cache the new Inknote page:', error)
        set({ offlineCacheError: true })
      })
      const after = currentSnapshot()
      if (before && after) pushEntry({ kind: 'note', before, after, label: 'page-add' })
    },

    async duplicatePage(pageId) {
      const note = get().note
      if (!note) return false
      return await runAction(false, async () => {
        const before = currentSnapshot()
        await get().saveAll()
        const page = await inknoteApi.duplicatePage(note.id, pageId)
        const pages = [...get().pages, page].sort((a, b) => a.position - b.position).map((entry, position) => ({ ...entry, position }))
        set((state) => ({
          pages,
          note: state.note ? { ...state.note, pageCount: pages.length } : null,
          activePageId: page.id,
          activePageIndex: pages.findIndex((entry) => entry.id === page.id),
          contentVersion: state.contentVersion + 1,
        }))
        const after = currentSnapshot()
        if (before && after) pushEntry({ kind: 'note', before, after, label: 'page-duplicate' })
        return true
      })
    },

    async deletePage(pageId) {
      const note = get().note
      if (!note) return false
      return await runAction(false, async () => {
        const before = currentSnapshot()
        const removedIndex = get().pages.findIndex((page) => page.id === pageId)
        const activeId = get().activePageId
        await inknoteApi.deletePage(note.id, pageId)
        dirtyPages.delete(pageId)
        const pages = get().pages.filter((page) => page.id !== pageId).map((page, position) => ({ ...page, position }))
        const remainingActive = pages.findIndex((page) => page.id === activeId)
        const nextIndex = activeId === pageId
          ? Math.max(0, Math.min(removedIndex, pages.length - 1))
          : Math.max(0, remainingActive)
        set((state) => ({
          pages,
          note: state.note ? { ...state.note, pageCount: pages.length } : null,
          activePageId: pages[nextIndex]?.id ?? null,
          activePageIndex: nextIndex,
          contentVersion: state.contentVersion + 1,
        }))
        const after = currentSnapshot()
        if (before && after) pushEntry({ kind: 'note', before, after, label: 'page-delete' })
        return true
      })
    },

    async clearPage(pageId) {
      const page = get().pages.find((entry) => entry.id === pageId)
      if (!page) return false
      return await runAction(false, async () => {
        const before = serializePageContent(page.content)
        const empty = emptyPageContent()
        get().replacePageContent(pageId, empty)
        const saved = await get().savePage(pageId)
        pushEntry({ kind: 'content', pageId, before, after: serializePageContent(empty), label: 'page-clear' })
        return saved
      })
    },

    async deleteBlankPages() {
      const pages = get().pages
      const blanks = pages.filter((page) => isEmptyPage(page.content))
      let removed = 0
      for (const page of blanks) {
        if (get().pages.length <= 1) break
        if (!await get().deletePage(page.id)) break
        removed += 1
      }
      return removed
    },

    async reorderPages(pageIds) {
      const note = get().note
      if (!note) return false
      return await runAction(false, async () => {
        const before = currentSnapshot()
        await inknoteApi.reorderPages(note.id, pageIds)
        const byId = new Map(get().pages.map((page) => [page.id, page]))
        const pages = pageIds.flatMap((id, position) => {
          const page = byId.get(id)
          return page ? [{ ...page, position }] : []
        })
        set((state) => ({ pages, contentVersion: state.contentVersion + 1 }))
        const after = currentSnapshot()
        if (before && after && !samePageOrder(before.pages, after.pages)) pushEntry({ kind: 'note', before, after, label: 'page-order' })
        return true
      })
    },

    async copyPageTo(targetNoteId, pageId) {
      const note = get().note
      if (!note) return
      if (!await get().savePage(pageId)) throw new Error(t('inknote.save_failed'))
      await inknoteApi.copyPage(targetNoteId, note.id, pageId)
      if (targetNoteId === note.id) await get().openNote(note.id)
    },

    async updateSettings(patch) {
      const current = get().library?.settings ?? DEFAULT_INKNOTE_SETTINGS
      const next = sanitizeInknoteSettings({ ...current, ...patch })
      set((state) => ({
        library: state.library ? { ...state.library, settings: next } : state.library,
      }))
      scheduleSettings(next)
    },

    async resetSettings() {
      set((state) => ({
        library: state.library ? { ...state.library, settings: sanitizeInknoteSettings(DEFAULT_INKNOTE_SETTINGS) } : state.library,
      }))
      await get().updateSettings(DEFAULT_INKNOTE_SETTINGS)
    },

    async refreshTemplates() {
      return await runAction(false, async () => {
        const templates = await inknoteApi.templates()
        set((state) => ({
          library: state.library ? { ...state.library, templates: templates.templates } : state.library,
        }))
        return true
      })
    },
    async addTemplate(input) {
      return await runAction(false, async () => {
        await inknoteApi.createTemplate(input)
        await get().refreshTemplates()
        return true
      })
    },
    async removeTemplate(id) {
      return await runAction(false, async () => {
        await inknoteApi.deleteTemplate(id)
        await get().refreshTemplates()
        return true
      })
    },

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
})

export function useInknoteSettings(): InknoteSettings {
  return useInknoteStore((state) => state.library?.settings ?? DEFAULT_INKNOTE_SETTINGS)
}
