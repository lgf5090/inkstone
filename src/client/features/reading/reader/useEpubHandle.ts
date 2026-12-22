/**
 * Opening one book.
 *
 * Parsing an archive's directory and its package document costs tens of milliseconds on a large book,
 * which is long enough to feel like a hang when a reader goes back to the shelf and returns. So the
 * parsed archive is kept for the session — the blob URLs a chapter mints are not, because those belong
 * to a mounted view and would leak the moment the reader closed the book.
 */
import { useEffect, useState } from 'react'
import type { ZipArchive } from '../engine/zip'
import { openZip } from '../engine/zip'
import type { EpubPackage } from '../engine/epub-package'
import { parseEpubPackage } from '../engine/epub-package'
import { createResourcePool, type PreparedChapter, type ResourcePool, prepareChapter } from '../engine/chapter'
import { readBookBlob } from '../store/library'
import { useSession } from '../../../store/session'
import type { BookRecord } from '../types'
import { useReaderSettings } from '../store/reader-settings'

export interface EpubHandle {
  kind: 'epub'
  bookId: string
  archive: ZipArchive
  pkg: EpubPackage
  pool: ResourcePool
  prepare: (slot: number) => Promise<PreparedChapter | null>
}

const PREPARED_CHAPTER_CACHE = 3
/** How many parsed archives the session keeps. Parsing is tens of milliseconds, memory is megabytes. */
const MAX_OPEN_ARCHIVES = 3

const cache = new Map<string, Promise<{ archive: ZipArchive; pkg: EpubPackage }>>()

/**
 * The cache key for a parsed archive.
 *
 * A book's id is derived from its file name and size, so two accounts on the same browser can hold
 * different books under the same id. The account is part of the key so one reader's parsed bytes can
 * never answer another reader's open.
 */
export function epubCacheKey(userId: string | null, bookId: string): string {
  return `${userId ?? 'anon'}|${bookId}`
}

function remember(key: string, opened: Promise<{ archive: ZipArchive; pkg: EpubPackage }>): void {
  // Map keeps insertion order, so re-inserting a hit makes the oldest key the least recently used.
  cache.delete(key)
  cache.set(key, opened)
  while (cache.size > MAX_OPEN_ARCHIVES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function recall(key: string): Promise<{ archive: ZipArchive; pkg: EpubPackage }> | undefined {
  const known = cache.get(key)
  if (!known) return undefined
  cache.delete(key)
  cache.set(key, known)
  return known
}

async function openEpub(bytes: Uint8Array): Promise<{ archive: ZipArchive; pkg: EpubPackage }> {
  const archive = await openZip(bytes)
  return { archive, pkg: await parseEpubPackage(archive) }
}

/**
 * The handle a reader draws pages from, or an error string to show.
 *
 * `null` while loading is deliberate: the caller renders a quiet placeholder rather than a spinner that
 * would flash for the majority of books, which open in well under a frame budget.
 */
export function useEpubHandle(book: BookRecord | null): { handle: EpubHandle | null; error: string | null } {
  const userId = useSession((state) => state.user?.id ?? null)
  const allowExternalImages = useReaderSettings((state) => state.loadExternalImages)
  const [handle, setHandle] = useState<EpubHandle | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!book) return
    if (book.format !== 'epub') {
      setError('unsupported')
      return
    }
    let cancelled = false
    let pool: ResourcePool | null = null
    setError(null)
    setHandle(null)
    void (async () => {
      const cacheKey = epubCacheKey(userId, book.id)
      const cached = recall(cacheKey)
      const opened = cached ?? (async () => {
        const blob = await readBookBlob(userId, book.id)
        if (!blob) throw new Error('missing')
        return openEpub(new Uint8Array(await blob.arrayBuffer()))
      })()
      if (!cached) remember(cacheKey, opened)
      try {
        const { archive, pkg } = await opened
        if (cancelled) return
        const created = createResourcePool(archive, pkg)
        pool = created
        const prepared = new Map<number, Promise<PreparedChapter | null>>()
        setHandle({
          kind: 'epub',
          bookId: book.id,
          archive,
          pkg,
          pool: created,
          prepare: (slot) => {
            const known = prepared.get(slot)
            if (known) return known
            if (prepared.size >= PREPARED_CHAPTER_CACHE) {
              const oldest = prepared.keys().next().value
              if (oldest !== undefined) prepared.delete(oldest)
            }
            const pending = prepareChapter({ pkg, archive, pool: created }, slot, READER_SCOPE, { allowExternalImages })
            prepared.set(slot, pending)
            return pending
          },
        })
      } catch (err) {
        // A failed open must not stay cached, or every retry of the same book gets the same rejection.
        if (cache.get(cacheKey) === opened) cache.delete(cacheKey)
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      cancelled = true
      // The archive is shared through the cache, but its blob URLs are not: leaving them would keep
      // every picture of every book this tab has opened alive until the tab closes.
      pool?.revokeAll()
    }
  }, [book, userId, allowExternalImages])

  return { handle, error }
}

/** The selector a chapter's own stylesheet is confined to. */
export const READER_SCOPE = '.reader-doc'

/** Forget a cached archive, which is what a deleted book needs so its bytes can be collected. */
export function dropBookHandle(bookId: string): void {
  for (const key of [...cache.keys()]) {
    const separator = key.indexOf('|')
    if (separator >= 0 && key.slice(separator + 1) === bookId) cache.delete(key)
  }
}

/** Forget every cached archive — when the account changes or the reading app goes away. */
export function clearEpubHandles(): void {
  cache.clear()
}
