import { createStore, del, get, set } from 'idb-keyval'
import type { InknoteLibraryResponse, InknoteNoteResponse } from '@shared/inknote/api'
import type { InknoteNoteMeta, InknotePageContent, InknoteRecording } from '@shared/inknote/types'
import { CLIENT_DATABASE_NAME } from '../../lib/runtime'

interface CachedLibrary extends InknoteLibraryResponse {
  savedAt: number
}

interface CachedNote extends InknoteNoteResponse {
  savedAt: number
}

interface CachedAsset {
  blob: Blob
  savedAt: number
}

interface CachedRecordings {
  recordings: InknoteRecording[]
  savedAt: number
}

export interface PendingInknotePage {
  id: string
  noteId: string
  afterPageId: string | null
  createdAt: number
}

const store = createStore(CLIENT_DATABASE_NAME, 'kv')
const pendingLocks = new Map<string, Promise<void>>()

function cacheKey(userId: string, scope: 'library' | 'note' | 'asset' | 'recordings' | 'pending-pages', id?: string): string {
  if (!userId) throw new Error('Inknote cache requires a user id')
  const segments = ['inknote-offline', encodeURIComponent(userId), scope]
  if (id !== undefined) segments.push(encodeURIComponent(id))
  return segments.join(':')
}

function isPendingPage(value: unknown): value is PendingInknotePage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const page = value as Partial<PendingInknotePage>
  return typeof page.id === 'string' && page.id.length > 0
    && typeof page.noteId === 'string' && page.noteId.length > 0
    && (page.afterPageId === null || typeof page.afterPageId === 'string')
    && typeof page.createdAt === 'number' && Number.isFinite(page.createdAt)
}

async function withPendingLock<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const key = cacheKey(userId, 'pending-pages')
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return await navigator.locks.request<Promise<T>>(key, task)
  }
  const previous = pendingLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  pendingLocks.set(key, current)
  try {
    return await previous.then(task)
  } finally {
    release()
    if (pendingLocks.get(key) === current) pendingLocks.delete(key)
  }
}

export async function saveCachedLibrary(userId: string, library: InknoteLibraryResponse): Promise<void> {
  await set(cacheKey(userId, 'library'), { ...library, savedAt: Date.now() }, store)
}

export async function readCachedLibrary(userId: string): Promise<CachedLibrary | undefined> {
  return await get<CachedLibrary>(cacheKey(userId, 'library'), store)
}

export async function saveCachedNote(userId: string, noteId: string, note: InknoteNoteResponse): Promise<void> {
  if (!noteId || note.note.id !== noteId) throw new Error('Inknote note cache requires a matching note id')
  if (note.note.encrypted) {
    await deleteCachedNote(userId, noteId)
    return
  }
  await set(cacheKey(userId, 'note', noteId), { ...note, savedAt: Date.now() }, store)
}

export async function readCachedNote(userId: string, noteId: string): Promise<CachedNote | undefined> {
  if (!noteId) throw new Error('Inknote note cache requires a note id')
  return await get<CachedNote>(cacheKey(userId, 'note', noteId), store)
}

export async function deleteCachedNote(userId: string, noteId: string): Promise<void> {
  if (!noteId) throw new Error('Inknote note cache requires a note id')
  await del(cacheKey(userId, 'note', noteId), store)
}

export async function saveCachedAsset(userId: string, assetId: string, blob: Blob): Promise<void> {
  if (!assetId) throw new Error('Inknote asset cache requires an asset id')
  await set(cacheKey(userId, 'asset', assetId), { blob, savedAt: Date.now() }, store)
}

export async function readCachedAsset(userId: string, assetId: string): Promise<CachedAsset | undefined> {
  if (!assetId) throw new Error('Inknote asset cache requires an asset id')
  return await get<CachedAsset>(cacheKey(userId, 'asset', assetId), store)
}

export async function saveCachedRecordings(userId: string, noteId: string, recordings: InknoteRecording[]): Promise<void> {
  if (!noteId) throw new Error('Inknote recording cache requires a note id')
  await set(cacheKey(userId, 'recordings', noteId), { recordings, savedAt: Date.now() }, store)
}

export async function readCachedRecordings(userId: string, noteId: string): Promise<CachedRecordings | undefined> {
  if (!noteId) throw new Error('Inknote recording cache requires a note id')
  return await get<CachedRecordings>(cacheKey(userId, 'recordings', noteId), store)
}

export async function enqueuePendingPage(userId: string, page: PendingInknotePage): Promise<void> {
  if (!isPendingPage(page)) throw new Error('Inknote pending page requires stable and note ids')
  await withPendingLock(userId, async () => {
    const stored = await get<unknown>(cacheKey(userId, 'pending-pages'), store)
    const pages = Array.isArray(stored) ? stored.filter(isPendingPage) : []
    const existing = pages.find((item) => item.id === page.id)
    const record: PendingInknotePage = {
      ...page,
      createdAt: existing?.createdAt ?? page.createdAt,
    }
    await set(cacheKey(userId, 'pending-pages'), existing
      ? pages.map((item) => item.id === page.id ? record : item)
      : [...pages, record], store)
  })
}

export async function listPendingPages(userId: string): Promise<PendingInknotePage[]> {
  const stored = await get<unknown>(cacheKey(userId, 'pending-pages'), store)
  return Array.isArray(stored) ? stored.filter(isPendingPage) : []
}

export async function removePendingPage(userId: string, pageId: string): Promise<void> {
  if (!pageId) throw new Error('Inknote pending page removal requires a page id')
  await withPendingLock(userId, async () => {
    const pages = await listPendingPages(userId)
    await set(cacheKey(userId, 'pending-pages'), pages.filter((page) => page.id !== pageId), store)
  })
}

function appendAssetId(ids: Set<string>, value: unknown): void {
  if (typeof value === 'string' && value.trim().length > 0) ids.add(value)
}

export function collectPageAssetIds(note: Pick<InknoteNoteMeta, 'coverAssetId' | 'sourcePdf'>, pages: InknotePageContent[]): string[] {
  const ids = new Set<string>()
  appendAssetId(ids, note.coverAssetId)
  appendAssetId(ids, note.sourcePdf?.assetId)
  for (const content of pages) {
    for (const image of content.images) appendAssetId(ids, image.assetId)
    appendAssetId(ids, content.bg?.assetId)
  }
  return [...ids]
}

export interface CacheNoteAssetsOptions {
  /** How many asset downloads may run at once. */
  concurrency?: number
  /** Stop storing assets once this many bytes were written for the note. */
  maxBytes?: number
}

const DEFAULT_ASSET_CONCURRENCY = 3
const DEFAULT_NOTE_ASSET_BUDGET = 60 * 1024 * 1024

export async function cacheNoteAssets(
  userId: string,
  note: InknoteNoteResponse,
  assets: ReadonlyMap<string, Blob>,
  fetcher?: (assetIds: readonly string[]) => Promise<ReadonlyMap<string, Blob>>,
  options: CacheNoteAssetsOptions = {},
): Promise<void> {
  const requiredIds = collectPageAssetIds(note.note, note.pages.map((page) => page.content))
  const cached = new Map(assets)
  const missing: string[] = []
  for (const assetId of requiredIds) {
    if (cached.has(assetId)) continue
    // Covers are replaced under the note's id, so their cached bytes can be stale; every other
    // asset is immutable, and bytes already stored offline need no second download.
    if (assetId !== note.note.coverAssetId) {
      const hit = await readCachedAsset(userId, assetId)
      if (hit) { cached.set(assetId, hit.blob); continue }
    }
    missing.push(assetId)
  }
  if (missing.length === 0) return
  if (!fetcher) throw new Error(`Inknote asset cache is missing asset ${missing[0]}`)
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_ASSET_CONCURRENCY, missing.length))
  const maxBytes = options.maxBytes ?? DEFAULT_NOTE_ASSET_BUDGET
  const queue = [...missing]
  let writtenBytes = 0
  let budgetSpent = false
  const worker = async (): Promise<void> => {
    while (!budgetSpent) {
      const assetId = queue.shift()
      if (assetId === undefined) return
      const fetched = await fetcher([assetId])
      const blob = fetched.get(assetId)
      if (!blob) throw new Error(`Inknote asset cache could not fetch asset ${assetId}`)
      if (writtenBytes + blob.size > maxBytes) { budgetSpent = true; return }
      writtenBytes += blob.size
      cached.set(assetId, blob)
      await saveCachedAsset(userId, assetId, blob)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
}
