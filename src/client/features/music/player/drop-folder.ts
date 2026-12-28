/**
 * Directory-aware drag-and-drop collection for the upload queue.
 *
 * Browsers cap FileSystemDirectoryReader.readEntries at 100 entries per callback, so a reader must be
 * polled until it returns an empty batch. Relative paths are written onto webkitRelativePath so two
 * files named `01.mp3` in different folders never collide in the folder-scan index.
 */

export interface DroppedDirectoryReaderLike {
  readEntries: (onSuccess: (entries: DroppedEntryLike[]) => void, onError?: (error: unknown) => void) => void
}

export interface DroppedEntryLike {
  name: string
  fullPath: string
  isFile: boolean
  isDirectory: boolean
  file?: (onSuccess: (file: File) => void, onError?: (error: unknown) => void) => void
  createReader?: () => DroppedDirectoryReaderLike
}

export type DropFolderLimitKind = 'depth' | 'count'

export const DROP_FOLDER_MAX_DEPTH = 8
export const DROP_FOLDER_MAX_FILES = 5_000

export class DropFolderLimitError extends Error {
  readonly kind: DropFolderLimitKind
  readonly limit: number

  constructor(kind: DropFolderLimitKind, limit: number) {
    super(`Folder drop ${kind} limit exceeded (${limit})`)
    this.name = 'DropFolderLimitError'
    this.kind = kind
    this.limit = limit
  }
}

interface DroppedItemLike {
  webkitGetAsEntry?: () => unknown
}

function readEntriesBatch(reader: DroppedDirectoryReaderLike): Promise<DroppedEntryLike[]> {
  return new Promise((resolve, reject) => {
    reader.readEntries(resolve, reject)
  })
}

function readEntryFile(entry: DroppedEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    if (!entry.file) {
      reject(new Error(`Dropped entry ${entry.name} cannot be read as a file`))
      return
    }
    entry.file(resolve, reject)
  })
}

async function readAllBatches(reader: DroppedDirectoryReaderLike): Promise<DroppedEntryLike[]> {
  const all: DroppedEntryLike[] = []
  for (;;) {
    const batch = await readEntriesBatch(reader)
    if (batch.length === 0) return all
    all.push(...batch)
  }
}

function relativePathOf(entry: DroppedEntryLike, parentPath: string): string {
  const full = (entry.fullPath || '').replace(/^\/+/, '')
  if (full) return full
  return parentPath ? `${parentPath}/${entry.name}` : entry.name
}

function withRelativePath(file: File, relativePath: string): File {
  if (file.webkitRelativePath) return file
  try {
    Object.defineProperty(file, 'webkitRelativePath', {
      value: relativePath,
      configurable: true,
    })
  } catch {
    // Older engines with non-extensible File objects still upload by name.
    return file
  }
  return file
}

/**
 * Collects files from dropped DataTransferItems, walking directory entries when the browser exposes
 * `webkitGetAsEntry()`. Falls back to flat `dataTransfer.files` when no directory entry is available.
 */
export async function collectDroppedFiles(
  items: ArrayLike<DroppedItemLike>,
  fallbackFiles?: ArrayLike<File> | null,
  options: { maxDepth?: number; maxFiles?: number } = {},
): Promise<File[]> {
  const maxDepth = options.maxDepth ?? DROP_FOLDER_MAX_DEPTH
  const maxFiles = options.maxFiles ?? DROP_FOLDER_MAX_FILES
  const entries: DroppedEntryLike[] = []
  let hasDirectoryEntry = false
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (!item?.webkitGetAsEntry) continue
    const raw = item.webkitGetAsEntry() as DroppedEntryLike | null
    if (!raw) continue
    entries.push(raw)
    if (raw.isDirectory) hasDirectoryEntry = true
  }

  if (!hasDirectoryEntry) {
    if (fallbackFiles) return Array.from(fallbackFiles)
    return entries.length > 0 ? Promise.all(entries.filter((entry) => entry.isFile).map(async (entry) => withRelativePath(await readEntryFile(entry), relativePathOf(entry, '')))) : []
  }

  const result: File[] = []
  const walk = async (entry: DroppedEntryLike, depth: number, parentPath: string): Promise<void> => {
    if (depth > maxDepth) throw new DropFolderLimitError('depth', maxDepth)
    if (entry.isDirectory) {
      if (!entry.createReader) return
      const children = await readAllBatches(entry.createReader())
      const nextParent = relativePathOf(entry, parentPath)
      for (const child of children) {
        await walk(child, depth + 1, nextParent)
      }
      return
    }
    if (!entry.isFile) return
    if (result.length >= maxFiles) throw new DropFolderLimitError('count', maxFiles)
    const file = await readEntryFile(entry)
    result.push(withRelativePath(file, relativePathOf(entry, parentPath)))
  }

  for (const entry of entries) {
    await walk(entry, 0, '')
  }
  return result
}
