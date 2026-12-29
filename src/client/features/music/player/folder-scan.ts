/**
 * Incremental local-folder scan index.
 *
 * A browser directory picker gives Files, not filesystem notifications, so the index remembers each
 * relative path's size and modified time. Only new or changed audio files enter the upload queue.
 */
import { MUSIC_ALL_FORMATS } from '@shared/music/constants'
import { isSidecarFile } from '../upload-sidecars'

export interface FolderScanEntry {
  size: number
  lastModified: number
}

export type FolderScanIndex = Record<string, FolderScanEntry>

export interface FolderScanResult {
  changed: File[]
  skipped: number
  sidecars: File[]
  index: FolderScanIndex
}

const STORAGE_KEY = 'inkstone.music.folder-scan.v1'
const AUDIO_EXTENSIONS = new Set<string>(MUSIC_ALL_FORMATS.map((format) => format.toLowerCase()))

function storageKey(namespace: string): string {
  return namespace === 'r2' ? STORAGE_KEY : `${STORAGE_KEY}.${namespace}`
}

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
  const sidecars: File[] = []
  let skipped = 0
  for (const file of files) {
    if (isSidecarFile(file)) {
      sidecars.push(file)
      continue
    }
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
  return { changed, skipped, sidecars, index: next }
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

/**
 * The index is committed in a second phase: only after a file really finishes uploading. Scanning
 * therefore never includes scanned-but-unsent files in the committed index, and failed, cancelled or
 * removed queue items stay candidates on the next incremental scan.
 */
export function commitFolderScanFiles(
  files: readonly File[],
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage,
  namespace = 'r2',
): boolean {
  const current = loadFolderScanIndex(storage, namespace)
  let changed = false
  for (const file of files) {
    if (!isAudioFile(file) || !file.webkitRelativePath) continue
    current[fileKey(file)] = { size: file.size, lastModified: file.lastModified }
    changed = true
  }
  if (!changed) return true
  return saveFolderScanIndex(current, storage, namespace)
}

export function loadFolderScanIndex(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage,
  namespace = 'r2',
): FolderScanIndex {
  if (!storage) return {}
  try {
    const raw = storage.getItem(storageKey(namespace))
    return raw ? sanitizeFolderScanIndex(JSON.parse(raw)) : {}
  } catch {
    return {}
  }
}

export function saveFolderScanIndex(
  index: FolderScanIndex,
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage,
  namespace = 'r2',
): boolean {
  if (!storage) return false
  try {
    storage.setItem(storageKey(namespace), JSON.stringify(sanitizeFolderScanIndex(index)))
    return true
  } catch {
    return false
  }
}