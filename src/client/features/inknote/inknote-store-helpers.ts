import { inknoteApi } from './api'
import type {
  InknotePage,
  InknotePageContent,
  InknoteSettings,
} from '@shared/inknote/types'
import type { InknoteNoteResponse, InknotePageSaveResponse } from '@shared/inknote/api'
import { parseInknotePageContent, serializePageContent } from '@shared/inknote/parse'
import { snapshotNote, trimHistory, type InknoteHistoryEntry, type NoteSnapshot } from '../../lib/inknote/history-entry'
import { ApiError } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { useSession } from '../../store/session'
import { deleteInknoteDraft, readInknoteDraft, writeInknoteDraft } from './drafts'
import {
  cacheNoteAssets,
  saveCachedAsset,
  saveCachedLibrary,
  saveCachedNote,
  saveCachedRecordings,
} from './offline-library'
import { createCoverManager } from './cover'
import { createAutoBackup } from './auto-backup'
import type { StoreApi } from 'zustand'
import { message } from './inknote-store-support'
import type { Conflict, InknoteState } from './store-types'

export function createInknoteStoreHelpers(
  set: StoreApi<InknoteState>['setState'],
  get: StoreApi<InknoteState>['getState'],
  deps: {
    covers: ReturnType<typeof createCoverManager>
    autoBackup: ReturnType<typeof createAutoBackup>
  },
) {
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
  const { covers, autoBackup } = deps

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
  }
}
