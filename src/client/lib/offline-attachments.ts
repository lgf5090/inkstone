/** Offline attachment byte cache with per-account quota, LRU eviction and readiness tracking. */
import { del, get, set } from 'idb-keyval'
import { create } from 'zustand'
import type { Attachment } from '@shared/types'
import { notesApi } from './api-notes'
import { KEY, store, userScopedKey } from './db-storage'
import { t } from './i18n'

export const OFFLINE_ATTACHMENT_SINGLE_MAX_BYTES = 50 * 1024 * 1024
export const OFFLINE_ATTACHMENT_QUOTA_MIN_MB = 10
export const OFFLINE_ATTACHMENT_QUOTA_MAX_MB = 2048
export const OFFLINE_ATTACHMENT_QUOTA_DEFAULT_MB = 200
const FILE_URL = /\/api\/files\/([A-Za-z0-9_-]{8,64})/g
const WIKI_ASSET = /!?\[\[([^\]|#]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg|pdf|txt|md|json|zip|mp3|wav|m4a|ogg|flac|mp4|webm|mov|m4v))(?:\|[^\]]*)?\]\]/gi
const MARKDOWN_ASSET = /!?\[[^\]]*\]\(([^)\s]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg|pdf|txt|md|json|zip|mp3|wav|m4a|ogg|flac|mp4|webm|mov|m4v))\)/gi

export interface OfflineAttachmentMeta {
  id: string
  filename: string
  mime: string
  size: number
  savedAt: number
  lastUsedAt: number
}

export interface OfflineAttachmentIndex {
  entries: Record<string, OfflineAttachmentMeta>
  noteAttachments: Record<string, string[]>
}

export interface OfflineAttachmentResult {
  total: number
  cached: number
  bytes: number
  skippedEncrypted: number
  skippedOversize: number
  skippedQuota: number
}

const emptyIndex = (): OfflineAttachmentIndex => ({ entries: {}, noteAttachments: {} })
const objectUrls = new Map<string, string>()

export const useOfflineAttachments = create<{ index: OfflineAttachmentIndex; ready: boolean }>(() => ({
  index: emptyIndex(),
  ready: false,
}))

function isIndex(value: unknown): value is OfflineAttachmentIndex {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Partial<OfflineAttachmentIndex>
  return Boolean(record.entries && typeof record.entries === 'object' && record.noteAttachments && typeof record.noteAttachments === 'object')
}

export function quotaBytesFromMb(mb: number): number {
  const clamped = Math.min(OFFLINE_ATTACHMENT_QUOTA_MAX_MB, Math.max(OFFLINE_ATTACHMENT_QUOTA_MIN_MB, Math.floor(mb || OFFLINE_ATTACHMENT_QUOTA_DEFAULT_MB)))
  return clamped * 1024 * 1024
}

export function extractAttachmentRefs(content: string): { ids: string[]; names: string[] } {
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const match of content.matchAll(FILE_URL)) if (match[1]) ids.add(match[1])
  for (const match of content.matchAll(WIKI_ASSET)) {
    const raw = (match[1] ?? '').trim()
    names.add((raw.split(/[\\/]/).pop() ?? raw).toLocaleLowerCase())
  }
  for (const match of content.matchAll(MARKDOWN_ASSET)) {
    const raw = (match[1] ?? '').trim()
    const file = /^\/api\/files\/([A-Za-z0-9_-]{8,64})/.exec(raw)
    if (file?.[1]) ids.add(file[1])
    else names.add((raw.split(/[\\/]/).pop() ?? raw).toLocaleLowerCase())
  }
  return { ids: [...ids], names: [...names] }
}

export async function loadOfflineAttachmentIndex(): Promise<OfflineAttachmentIndex> {
  const raw = await get<unknown>(userScopedKey(KEY.offlineAttachmentIndex), store).catch(() => null)
  const index = isIndex(raw) ? raw : emptyIndex()
  useOfflineAttachments.setState({ index, ready: true })
  return index
}

async function persistIndex(index: OfflineAttachmentIndex): Promise<void> {
  useOfflineAttachments.setState({ index, ready: true })
  await set(userScopedKey(KEY.offlineAttachmentIndex), index, store).catch((error: unknown) => {
    console.warn('[inkstone] offline attachment index write failed:', error)
  })
}

function totalIndexBytes(index: OfflineAttachmentIndex): number {
  return Object.values(index.entries).reduce((sum, entry) => sum + entry.size, 0)
}

async function listAllAttachments(): Promise<Attachment[]> {
  const files: Attachment[] = []
  let cursor: string | null | undefined
  for (let page = 0; page < 20; page++) {
    const result = await notesApi.files.list(cursor ?? undefined)
    files.push(...result.files)
    cursor = result.nextCursor
    if (!cursor) break
  }
  return files
}

export function findReferencedAttachments(content: string, files: readonly Attachment[]): Attachment[] {
  const { ids, names } = extractAttachmentRefs(content)
  const byId = new Map(files.map((file) => [file.id, file]))
  const byName = new Map(files.map((file) => [file.filename.toLocaleLowerCase(), file]))
  const found = new Map<string, Attachment>()
  for (const id of ids) {
    const file = byId.get(id)
    if (file) found.set(file.id, file)
  }
  for (const name of names) {
    const file = byName.get(name)
    if (file) found.set(file.id, file)
  }
  return [...found.values()]
}

export async function estimateNoteAttachmentSize(content: string): Promise<Attachment[]> {
  try {
    return findReferencedAttachments(content, await listAllAttachments())
  } catch (error) {
    console.warn('[inkstone] attachment estimate failed:', error)
    return []
  }
}

function blobKey(id: string): string {
  return userScopedKey(KEY.offlineAttachment(id))
}

async function evictForSpace(index: OfflineAttachmentIndex, needed: number, quotaBytes: number, protectedIds: Set<string>): Promise<{ index: OfflineAttachmentIndex; skipped: boolean }> {
  let next: OfflineAttachmentIndex = {
    entries: { ...index.entries },
    noteAttachments: { ...index.noteAttachments },
  }
  const victims = Object.values(next.entries).sort((left, right) => left.lastUsedAt - right.lastUsedAt)
  let total = totalIndexBytes(next)
  for (const victim of victims) {
    if (total + needed <= quotaBytes) break
    if (protectedIds.has(victim.id)) continue
    delete next.entries[victim.id]
    for (const noteId of Object.keys(next.noteAttachments)) {
      next.noteAttachments[noteId] = (next.noteAttachments[noteId] ?? []).filter((id) => id !== victim.id)
    }
    const url = objectUrls.get(victim.id)
    if (url) {
      URL.revokeObjectURL(url)
      objectUrls.delete(victim.id)
    }
    await del(blobKey(victim.id), store).catch(() => {})
    total -= victim.size
  }
  return { index: next, skipped: total + needed > quotaBytes }
}

export async function cacheNoteAttachments(noteId: string, candidates: readonly Attachment[], quotaBytes: number): Promise<OfflineAttachmentResult> {
  const result: OfflineAttachmentResult = { total: candidates.length, cached: 0, bytes: 0, skippedEncrypted: 0, skippedOversize: 0, skippedQuota: 0 }
  let index = useOfflineAttachments.getState().index
  const protectedIds = new Set(candidates.map((file) => file.id))
  const cachedIds: string[] = []
  for (const file of candidates) {
    if (file.encryption && file.encryption !== 'none') {
      result.skippedEncrypted++
      continue
    }
    if (file.size > OFFLINE_ATTACHMENT_SINGLE_MAX_BYTES) {
      result.skippedOversize++
      continue
    }
    const already = index.entries[file.id]
    if (already) {
      cachedIds.push(file.id)
      result.cached++
      result.bytes += already.size
      continue
    }
    const evicted = await evictForSpace(index, file.size, quotaBytes, protectedIds)
    index = evicted.index
    if (evicted.skipped) {
      result.skippedQuota++
      continue
    }
    try {
      const response = await fetch(`/api/files/${encodeURIComponent(file.id)}`, { credentials: 'same-origin', cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      if (blob.size > OFFLINE_ATTACHMENT_SINGLE_MAX_BYTES) {
        result.skippedOversize++
        continue
      }
      const check = await evictForSpace(index, blob.size, quotaBytes, protectedIds)
      index = check.index
      if (check.skipped) {
        result.skippedQuota++
        continue
      }
      await set(blobKey(file.id), { blob, mime: blob.type || file.mime }, store)
      const now = Date.now()
      index.entries[file.id] = { id: file.id, filename: file.filename, mime: file.mime, size: blob.size, savedAt: now, lastUsedAt: now }
      cachedIds.push(file.id)
      result.cached++
      result.bytes += blob.size
    } catch (error) {
      console.warn('[inkstone] offline attachment download failed:', file.id, error)
    }
  }
  index.noteAttachments[noteId] = cachedIds
  await persistIndex({ entries: index.entries, noteAttachments: index.noteAttachments })
  return result
}

export async function cacheAttachmentsForNote(noteId: string, content: string, quotaBytes: number): Promise<OfflineAttachmentResult> {
  const candidates = await estimateNoteAttachmentSize(content)
  return await cacheNoteAttachments(noteId, candidates, quotaBytes)
}

export async function getOfflineAttachmentObjectUrl(id: string): Promise<string | null> {
  const existing = objectUrls.get(id)
  if (existing) return existing
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return null
  let stored: { blob?: Blob; mime?: string } | undefined
  try {
    stored = await get<{ blob?: Blob; mime?: string } | undefined>(blobKey(id), store)
  } catch {
    // IndexedDB is unavailable in private browsing or non-browser test environments.
    return null
  }
  if (!stored?.blob) return null
  let url: string
  try {
    url = URL.createObjectURL(stored.blob)
  } catch {
    // Some sandboxed environments expose Blob objects without URL.createObjectURL.
    return null
  }
  objectUrls.set(id, url)
  const index = useOfflineAttachments.getState().index
  if (index.entries[id]) {
    const entry = { ...index.entries[id]!, lastUsedAt: Date.now() }
    const next = { entries: { ...index.entries, [id]: entry }, noteAttachments: index.noteAttachments }
    useOfflineAttachments.setState({ index: next })
  }
  return url
}

export function attachmentIdFromUrl(url: string | null): string | null {
  if (!url) return null
  const match = /\/api\/files\/([A-Za-z0-9_-]{8,64})(?:[?#].*)?$/.exec(url)
  return match?.[1] ?? null
}

export async function applyOfflineAttachmentSources(root: ParentNode, options: { offline: boolean }): Promise<void> {
  const elements = [...root.querySelectorAll<HTMLElement>('img[src], a[href], video[src], audio[src], source[src], iframe[src]')]
  for (const element of elements) {
    for (const attribute of ['src', 'href']) {
      const value = element.getAttribute(attribute)
      const id = attachmentIdFromUrl(value)
      if (!id) continue
      const cached = await getOfflineAttachmentObjectUrl(id)
      if (cached) {
        element.setAttribute(attribute, cached)
        element.setAttribute('data-offline-cached', 'true')
        continue
      }
      if (!options.offline) continue
      const label = t('notes.attachment_not_cached_offline')
      if (element.tagName === 'IMG') {
        const placeholder = document.createElement('span')
        placeholder.className = 'attachment-offline-missing'
        placeholder.setAttribute('role', 'note')
        placeholder.textContent = label
        element.replaceWith(placeholder)
        break
      }
      element.setAttribute('data-attachment-offline-missing', 'true')
      element.setAttribute('title', label)
      if (element.tagName === 'A') element.setAttribute('aria-disabled', 'true')
    }
  }
}

export function offlineReadiness(noteId: string, pinned: boolean, index: OfflineAttachmentIndex): 'none' | 'text' | 'complete' {
  if (!pinned) return 'none'
  return (index.noteAttachments[noteId]?.length ?? 0) > 0 ? 'complete' : 'text'
}

export async function clearOfflineAttachments(): Promise<void> {
  const index = useOfflineAttachments.getState().index
  for (const url of objectUrls.values()) URL.revokeObjectURL(url)
  objectUrls.clear()
  await Promise.all(Object.keys(index.entries).map((id) => del(blobKey(id), store).catch(() => {})))
  await persistIndex(emptyIndex())
}

export function offlineAttachmentStats(index: OfflineAttachmentIndex): { count: number; noteCount: number; totalBytes: number } {
  return {
    count: Object.keys(index.entries).length,
    noteCount: Object.values(index.noteAttachments).filter((ids) => ids.length > 0).length,
    totalBytes: totalIndexBytes(index),
  }
}