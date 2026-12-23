/**
 * Incremental local-folder scan index.
 *
 * A browser directory picker gives Files, not filesystem notifications, so the index remembers each
 * relative path's size and modified time. Only new or changed audio files enter the upload queue.
 */
import { MUSIC_ALL_FORMATS } from '@shared/music/constants'

export interface FolderScanEntry {
  size: number
  lastModified: number
}

export type FolderScanIndex = Record<string, FolderScanEntry>

export interface FolderScanResult {
  changed: File[]
  skipped: number
  index: FolderScanIndex
}

const STORAGE_KEY = 'inkstone.music.folder-scan.v1'
const AUDIO_EXTENSIONS = new Set<string>(MUSIC_ALL_FORMATS.map((format) => format.toLowerCase()))

function fileKey(file: File): string {
  return file.webkitRelativePath || file.name
}

function isAudioFile(file: File): boolean {
  const name = file.name.toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot > 0 && AUDIO_EXTENSIONS.has(name.slice(dot + 1))
}

export function scanFolderFiles(files: readonly File[], previous: FolderScanIndex): FolderScanResult {
  const next: FolderScanIndex = { ...previous }
  const changed: File[] = []
  let skipped = 0
  for (const file of files) {
    if (!isAudioFile(file)) continue
    const key = fileKey(file)
    const before = previous[key]
    const entry: FolderScanEntry = { size: file.size, lastModified: file.lastModified }
    next[key] = entry
    if (before && before.size === entry.size && before.lastModified === entry.lastModified) {
      skipped += 1
      continue
    }
    changed.push(file)
  }
  return { changed, skipped, index: next }
}

export function sanitizeFolderScanIndex(input: unknown): FolderScanIndex {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const result: FolderScanIndex = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!key || key.length > 1024 || !value || typeof value !== 'object') continue
    const entry = value as Record<string, unknown>
    if (typeof entry.size !== 'number' || typeof entry.lastModified !== 'number') continue
    if (!Number.isFinite(entry.size) || !Number.isFinite(entry.lastModified) || entry.size < 0) continue
    result[key] = { size: entry.size, lastModified: entry.lastModified }
  }
  return result
}

export function loadFolderScanIndex(storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): FolderScanIndex {
  if (!storage) return {}
  try {
    const raw = storage.getItem(STORAGE_KEY)
    return raw ? sanitizeFolderScanIndex(JSON.parse(raw)) : {}
  } catch {
    return {}
  }
}

export function saveFolderScanIndex(index: FolderScanIndex, storage: Pick<Storage, 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): boolean {
  if (!storage) return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitizeFolderScanIndex(index)))
    return true
  } catch {
    return false
  }
}