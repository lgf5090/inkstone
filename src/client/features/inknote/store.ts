/** The Inknote client store: the library, one open note, page saves and optimistic metadata. */
import { create } from 'zustand'
import { inknoteApi } from './api'
import type {
  InknoteNoteMeta,
  InknotePage,
  InknotePageContent,
  InknoteSettings,
} from '@shared/inknote/types'
import type { InknoteNoteResponse, InknotePageSaveResponse } from '@shared/inknote/api'
import { emptyPageContent, parseInknotePageContent, serializePageContent } from '@shared/inknote/parse'
import { isEmptyPage } from '../../lib/inknote/note-search'
import { samePageOrder, snapshotNote, trimHistory, type InknoteHistoryEntry, type NoteSnapshot } from '../../lib/inknote/history-entry'
import { sanitizeInknoteSettings } from '@shared/inknote/settings'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import { ApiError } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { useSession } from '../../store/session'
import { randomLocalId } from '../../lib/random-id'
import { deleteInknoteDraft, readInknoteDraft, writeInknoteDraft } from './drafts'
import {
  cacheNoteAssets,
  deleteCachedNote,
  enqueuePendingPage,
  listPendingPages,
  readCachedLibrary,
  readCachedNote,
  removePendingPage,
  saveCachedAsset,
  saveCachedLibrary,
  saveCachedNote,
  saveCachedRecordings,
} from './offline-library'
import { createCoverManager } from './cover'
import { createAutoBackup } from './auto-backup'
import type { Conflict, InknoteState } from './store-types'

export type { InknoteSaveState } from './store-types'

const saveTimers = new Map<string, number>()
/** Page ids whose content changed since the last successful save. */
const dirtyPages = new Set<string>()
const inFlight = new Map<string, Promise<boolean>>()
const SAVE_DELAY = 1_200
const SETTINGS_SAVE_DELAY = 350
const IMAGE_INSERT_MAX_WIDTH = 0.44
const IMAGE_INSERT_MAX_HEIGHT = 0.3
const OPEN_NOTE_CACHE_CONCURRENCY = 3
/** Assets kept offline for one note; a larger note falls back to the network for the rest. */
const OPEN_NOTE_CACHE_MAX_BYTES = 60 * 1024 * 1024
const syncChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('inknote-tabs')
const contentVersions = new Map<string, number>()
let settingsTimer: number | undefined
let pendingSettings: InknoteSettings | null = null
let offlineReplay: Promise<void> | null = null

function message(error: unknown): string {
  if (error instanceof ApiError) return error.serverMessage ?? error.message
  return error instanceof Error ? error.message : 'Something went wrong'
}

function updateLibraryNote(
  library: InknoteState['library'],
  note: InknoteNoteMeta,
): InknoteState['library'] {
  if (!library) return library
  return { ...library, notes: library.notes.map((entry) => entry.id === note.id ? note : entry) }
}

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
  function cacheUserId(): string | null {
    return useSession.getState().user?.id ?? null
  }

  function isOfflineError(error: unknown): boolean {
    return error instanceof ApiError ? error.status === 0 : typeof navigator !== 'undefined' && !navigator.onLine
  }

  async function runAction<T>(fallback: T, action: () => Promise<T>): Promise<T> {
    try {
      return await action()
    } catch (error) {
      set({ error: message(error) })
      return fallback
    }
  }

  async function fetchAssetBlob(url: string): Promise<Blob> {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Inknote asset request failed with ${response.status}`)
    return response.blob()
  }

  async function cacheAssetUrl(url: string): Promise<void> {
    const userId = cacheUserId()
    const match = /^\/api\/inknote\/assets\/([^/?]+)/.exec(url)
    if (!userId || !match) return
    await saveCachedAsset(userId, match[1]!, await fetchAssetBlob(url))
  }

  async function cacheOpenNoteAssets(response: InknoteNoteResponse): Promise<void> {
    if (response.note.encrypted) return
    const userId = cacheUserId()
    if (!userId) return
    await cacheNoteAssets(userId, response, new Map(), async (assetIds) => {
      const blobs = new Map<string, Blob>()
      for (const assetId of assetIds) blobs.set(assetId, await fetchAssetBlob(`/api/inknote/assets/${assetId}`))
      return blobs
    }, { concurrency: OPEN_NOTE_CACHE_CONCURRENCY, maxBytes: OPEN_NOTE_CACHE_MAX_BYTES })
    // Recording metadata is tiny and keeps the list readable offline; audio bytes are cached on
    // playback (RecordingPanel) instead of downloading every recording the moment a note opens.
    const recordings = await inknoteApi.recordings(response.note.id)
    await saveCachedRecordings(userId, response.note.id, recordings.recordings)
  }

  async function cacheCurrentNote(): Promise<void> {
    const userId = cacheUserId()
    const { note, pages } = get()
    if (!userId || !note) return
    await saveCachedNote(userId, note.id, { note, pages })
  }

  async function cacheCurrentLibrary(): Promise<void> {
    const userId = cacheUserId()
    const library = get().library
    if (!userId || !library) return
    await saveCachedLibrary(userId, {
      ...library,
      counts: {
        subjects: library.subjects.length,
        notebooks: library.notebooks.length,
        notes: library.notes.length,
      },
    })
  }

  async function readDrafts(noteId: string, pages: InknotePage[]): Promise<InknoteState['drafts']> {
    const drafts: InknoteState['drafts'] = {}
    for (const page of pages) {
      const key = `inknote-draft:${noteId}:${page.id}`
      try {
        const draft = await readInknoteDraft(key)
        if (!draft) continue
        const content = parseInknotePageContent(draft.content)
        if (content.ok) drafts[page.id] = { content: content.content, savedAt: draft.savedAt, offline: draft.offline }
        try { localStorage.removeItem(key) } catch { /* storage may be unavailable */ }
      } catch (error) { console.warn('[inkstone] Could not read Inknote draft:', error) }
    }
    return drafts
  }

  async function persist(pageId: string): Promise<boolean> {
    if (get().replaying) return true
    const { note } = get()
    if (!note) return false
    const running = inFlight.get(pageId)
    if (running) {
      // A save started before this edit. Remember that the row is dirty and let the finished request
      // start a second one; returning the in-flight result alone used to lose the newer content.
      dirtyPages.add(pageId)
      return running
    }
    if (!dirtyPages.has(pageId)) return true
    dirtyPages.delete(pageId)
    const promise = persistNow(note.id, pageId)
    inFlight.set(pageId, promise)
    let saved = false
    try {
      saved = await promise
    } finally {
      inFlight.delete(pageId)
    }
    // An edit that landed while this request was in flight starts one more save, and the caller waits
    // for it rather than learning about it after the tab has already gone. A failed save keeps its
    // dirty mark for the next scheduled retry instead of spinning here.
    if (saved && dirtyPages.has(pageId)) return persist(pageId)
    return saved
  }

  async function completeSave(noteId: string, pageId: string, page: InknotePage, saved: InknotePageSaveResponse): Promise<void> {
    if (page.position === 0) contentVersions.set(noteId, (contentVersions.get(noteId) ?? 0) + 1)
    const contentVersion = contentVersions.get(noteId)
    await deleteInknoteDraft(`inknote-draft:${noteId}:${pageId}`)
      .catch((error) => console.warn('[inkstone] Could not remove the saved Inknote draft:', error))
    // Only the rows that moved are rebuilt. A save that changed nothing used to hand every page and
    // the note a fresh object, and the canvas read that as a new document: its effects ran setPage and
    // fitView mid-stroke, which is how a stroke was cut or a zoom snapped back while autosave ran.
    set((state) => {
      const current = state.pages.find((entry) => entry.id === pageId)
      const pageMoved = current !== undefined && (current.rev !== saved.rev || current.updatedAt !== saved.updatedAt)
      const noteMoved = state.note !== null && state.note.id === noteId && state.note.updatedAt !== saved.updatedAt
      const drafts = Object.prototype.hasOwnProperty.call(state.drafts, pageId)
        ? Object.fromEntries(Object.entries(state.drafts).filter(([id]) => id !== pageId))
        : state.drafts
      if (!pageMoved && !noteMoved && drafts === state.drafts) return { saveState: 'saved' }
      return {
        pages: pageMoved
          ? state.pages.map((entry) => entry.id === pageId ? { ...entry, rev: saved.rev, updatedAt: saved.updatedAt } : entry)
          : state.pages,
        note: noteMoved && state.note ? { ...state.note, updatedAt: saved.updatedAt } : state.note,
        library: state.library
          ? { ...state.library, notes: state.library.notes.map((entry) => entry.id === noteId ? { ...entry, updatedAt: saved.updatedAt, ...(contentVersion === undefined ? {} : { contentVersion }) } : entry) }
          : state.library,
        drafts,
        saveState: 'saved',
        saveError: null,
      }
    })
    try {
      if (!dirtyPages.has(pageId)) await cacheCurrentNote()
    } catch (error) {
      console.warn('[inkstone] Could not update the offline Inknote copy:', error)
      set({ offlineCacheError: true })
    }
    syncChannel?.postMessage({ type: 'page-saved', noteId, pageId, rev: saved.rev })
    if (saved.dropped > 0) useUi.getState().toast({ title: t('inknote.save_dropped', { count: String(saved.dropped) }), tone: 'danger' })
    if (page.position === 0) {
      const current = get()
      if (current.note?.id === noteId) void covers.uploadFirstPageCover(noteId, current.note, page, contentVersion ?? 0)
    }
    void autoBackup.maybe(get().library?.settings.autoBackup ?? true)
  }

  async function persistNow(noteId: string, pageId: string): Promise<boolean> {
    const { pages } = get()
    const page = pages.find((entry) => entry.id === pageId)
    // Nothing left to save: the page was deleted, or the open note changed while an earlier failed
    // save was still marked dirty (its draft already lives under the old note id). Treat this as a
    // successful no-op instead of reporting a failure for the note that is now open.
    if (!page) return true
    set({ saveState: 'saving', saveError: null })
    try {
      const content = serializePageContent(page.content)
      let saved: InknotePageSaveResponse
      try {
        saved = await inknoteApi.savePage(noteId, pageId, content, page.rev)
      } catch (error) {
        const current = error instanceof ApiError && error.status === 409
          ? (error.details as { current?: Conflict } | undefined)?.current
          : undefined
        if (!current || current.content !== content) throw error
        saved = { rev: current.rev, updatedAt: current.updatedAt, dropped: 0 }
      }
      await completeSave(noteId, pageId, page, saved)
      return true
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        const details = error.details as { current?: Conflict } | undefined
        const current = details?.current
        if (current) {
          set((state) => ({
            conflicts: { ...state.conflicts, [pageId]: current },
            saveState: 'conflict',
            saveError: 'This page was changed elsewhere',
          }))
          // The page in this tab is still unsaved. Keep it as a draft so closing the tab cannot lose it.
          dirtyPages.add(pageId)
          const latest = get().pages.find((entry) => entry.id === pageId) ?? page
          await writeDraft(noteId, pageId, latest, false)
          return false
        }
      }
      const offline = error instanceof ApiError ? error.status === 0 : true
      const latest = get().pages.find((entry) => entry.id === pageId) ?? page
      await writeDraft(noteId, pageId, latest, offline)
      dirtyPages.add(pageId)
      set({ saveState: offline ? 'offline' : 'error', saveError: message(error) })
      return false
    }
  }

  async function writeDraft(noteId: string, pageId: string, page: { content: InknotePageContent; rev: number }, offline: boolean): Promise<void> {
    const savedAt = Date.now()
    const draft = { content: serializePageContent(page.content), baseRev: page.rev, savedAt, offline }
    try {
      await writeInknoteDraft(`inknote-draft:${noteId}:${pageId}`, draft)
    } catch (error) {
      console.warn('[inkstone] Could not persist the Inknote draft:', error)
      set({ saveState: 'error', saveError: message(error) })
      return
    }
    set((state) => ({
      drafts: { ...state.drafts, [pageId]: { content: page.content, savedAt, offline } },
    }))
    try {
      await cacheCurrentNote()
    } catch (error) {
      console.warn('[inkstone] Could not cache the offline Inknote draft:', error)
      set({ offlineCacheError: true })
    }
  }

  function scheduleSave(pageId: string) {
    dirtyPages.add(pageId)
    const existing = saveTimers.get(pageId)
    if (existing) window.clearTimeout(existing)
    set({ saveState: 'pending' })
    saveTimers.set(pageId, window.setTimeout(() => {
      saveTimers.delete(pageId)
      void persist(pageId)
    }, SAVE_DELAY))
  }

  async function flushSettings(): Promise<void> {
    if (settingsTimer !== undefined) {
      window.clearTimeout(settingsTimer)
      settingsTimer = undefined
    }
    const config = pendingSettings
    pendingSettings = null
    if (!config) return
    try {
      const saved = await inknoteApi.saveSettings(config, get().settingsUpdatedAt || undefined)
      set({ settingsUpdatedAt: saved.updatedAt })
    } catch (error) {
      // A 409 means this tab's token was from before another device's write. Keeping the stale token
      // made every later save fail the same way, silently, until the page was reloaded — so the
      // server's timestamp is read back here and the next save carries it.
      if (error instanceof ApiError && error.status === 409) {
        try {
          const latest = await inknoteApi.settings()
          set({ settingsUpdatedAt: latest.updatedAt })
        } catch {
          // The conflict itself is still reported below; a read that also failed changes nothing
          // about what the reader has to do.
        }
      }
      set({ error: message(error) })
    }
  }

  function scheduleSettings(config: InknoteSettings): void {
    pendingSettings = config
    if (settingsTimer !== undefined) window.clearTimeout(settingsTimer)
    settingsTimer = window.setTimeout(() => {
      settingsTimer = undefined
      void flushSettings()
    }, SETTINGS_SAVE_DELAY)
  }

  function currentSnapshot(): NoteSnapshot | null {
    const { note, pages } = get()
    return note ? snapshotNote(note, pages) : null
  }

  function pushEntry(entry: InknoteHistoryEntry): void {
    if (get().applyingHistory || get().replaying) return
    set((state) => ({ undoStack: trimHistory([...state.undoStack, entry]), redoStack: [] }))
  }

  async function reloadNoteSilently(noteId: string, index: number): Promise<void> {
    const response = await inknoteApi.note(noteId, 'all')
    const safeIndex = Math.min(Math.max(0, index), Math.max(0, response.pages.length - 1))
    set((state) => ({
      note: response.note,
      pages: response.pages,
      activePageId: response.pages[safeIndex]?.id ?? null,
      activePageIndex: safeIndex,
      contentVersion: state.contentVersion + 1,
      conflicts: {},
      saveState: 'saved',
      library: state.library
        ? { ...state.library, notes: state.library.notes.map((entry) => entry.id === noteId ? response.note : entry) }
        : state.library,
    }))
  }

  async function applyEntry(entry: InknoteHistoryEntry, side: 'before' | 'after'): Promise<void> {
    if (entry.kind === 'content') {
      const parsed = parseInknotePageContent(side === 'before' ? entry.before : entry.after)
      if (!parsed.ok) throw new Error(t('inknote.error.history_unreadable'))
      dirtyPages.add(entry.pageId)
      set((state) => ({
        pages: state.pages.map((page) => page.id === entry.pageId ? { ...page, content: parsed.content } : page),
        contentVersion: state.contentVersion + 1,
      }))
      if (!await get().savePage(entry.pageId)) throw new Error(t('inknote.error.history_save_failed'))
      return
    }
    const target = side === 'before' ? entry.before : entry.after
    const state = get()
    const note = state.note
    if (!note || note.id !== target.noteId) return
    await inknoteApi.replaceNote(note.id, {
      baseRev: note.rev,
      title: target.title,
      notebookId: target.notebookId,
      paper: target.paper,
      pageWidth: target.pageWidth,
      pageHeight: target.pageHeight,
      colorTag: target.colorTag,
      pinned: target.pinned,
      pages: target.pages.map((page) => ({ id: page.id, content: serializePageContent(page.content) })),
    })
    await reloadNoteSilently(note.id, state.activePageIndex)
  }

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
