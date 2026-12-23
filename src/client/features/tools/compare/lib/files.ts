/**
 * Reading the files a comparison is made of.
 *
 * A text side is decoded in chunks through `TextDecoderStream`, so a 20 MB file reports progress
 * instead of freezing the page while one `file.text()` resolves. The encoding is decided once from
 * a 64 KB sample; when even that cannot be settled the caller is told, rather than handed mojibake.
 */
import { ENCODING_SAMPLE_BYTES, detectEncoding, encodingSample, looksBinary, type TextEncoding } from '@shared/tools/compare/encoding'
import { ASSET_LIMITS, type DirEntry, type DirManifest, type DirSkipped } from '@shared/tools/compare/types'

export class UnreadableTextError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnreadableTextError'
  }
}

export interface DecodedText {
  text: string
  encoding: TextEncoding
  bytes: number
  /** True when the file looks binary; the text side is then refused rather than guessed. */
  binary: boolean
}

export interface TextFileInspection {
  encoding: TextEncoding | null
  confident: boolean
  binary: boolean
  sample: Uint8Array
}

async function readSample(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, ENCODING_SAMPLE_BYTES).arrayBuffer())
}

/** Inspects the leading bytes once: what codepage it suggests, whether that is certain, and if binary. */
export async function inspectTextFile(file: File): Promise<TextFileInspection> {
  const raw = await readSample(file)
  const sample = encodingSample(raw)
  const detection = detectEncoding(raw)
  return {
    encoding: detection.encoding,
    confident: detection.confident,
    binary: looksBinary(sample),
    sample,
  }
}

/** Decides the decoder from a sample of the file itself. */
export async function detectFileEncoding(file: File): Promise<TextEncoding | null> {
  return (await inspectTextFile(file)).encoding
}

export async function fileLooksBinary(file: File): Promise<boolean> {
  return (await inspectTextFile(file)).binary
}

export async function decodeFile(
  file: File,
  encoding: TextEncoding | null,
  onProgress?: (loaded: number, total: number) => void,
): Promise<DecodedText> {
  let chosen = encoding
  const explicit = Boolean(encoding)
  if (!chosen) {
    const inspection = await inspectTextFile(file)
    // A guess without a mark (GBK, wide text without a BOM) could quietly draw mojibake; the screen
    // asks the reader to pick a decoder instead.
    if (!inspection.encoding || !inspection.confident) throw new UnreadableTextError('unknown-encoding')
    chosen = inspection.encoding
  }
  if (!explicit && !chosen.startsWith('utf-16')) {
    // Only peek for binary on an automatic choice: a reader who picked a decoder explicitly gets the
    // attempt they asked for, and a bad guess fails on the strict decoder instead of being refused.
    const sample = encodingSample(await readSample(file))
    if (looksBinary(sample)) throw new UnreadableTextError('binary')
  }

  const total = file.size
  let text = ''
  const stream = file.stream()
  const reader = stream.getReader()
  const decoder = new TextDecoder(chosen, { fatal: true })
  let loaded = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      loaded += value.byteLength
      text += decoder.decode(value, { stream: true })
      onProgress?.(loaded, total)
    }
    text += decoder.decode()
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw new UnreadableTextError(error instanceof Error ? error.message : 'decode-failed')
  } finally {
    reader.releaseLock()
  }
  return { text, encoding: chosen, bytes: total, binary: false }
}

export async function sha256Hex(input: Uint8Array | ArrayBuffer): Promise<string> {
  // WebCrypto hashes the whole backing buffer; a subarray view must be copied to cover only its slice.
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const DIRECTORY_LIMITS = {
  entries: ASSET_LIMITS.dirEntries,
  totalBytes: 200 * 1024 * 1024,
  singleFileBytes: 32 * 1024 * 1024,
} as const

/** Names nobody wants compared even when a folder happens to contain them. */
export const DEFAULT_EXCLUDED_DIRECTORIES: readonly string[] = ['.git', 'node_modules', '__pycache__']

export interface ManifestProgress {
  files: number
  bytes: number
  label: string
}

export interface ManifestBuildOptions {
  exclude?: readonly string[]
  /** The File behind every path, so the directory view can open a file without asking again. */
  fileMap?: Map<string, File>
}

const manifestFiles = new WeakMap<DirManifest, Map<string, File>>()

/** The files a manifest was built from, for opening one row in the text or image comparison. */
export function fileMapFor(manifest: DirManifest): Map<string, File> {
  return manifestFiles.get(manifest) ?? new Map()
}

function pathParts(path: string): string[] {
  return path.replace(/\\/g, '/').split('/').filter(Boolean)
}

function isExcluded(parts: readonly string[], exclude: ReadonlySet<string>): boolean {
  return parts.some((part) => exclude.has(part))
}

/** Builds a manifest from the flat file list a directory picker hands back. */
export async function manifestFromFiles(
  files: readonly File[],
  root: string,
  onProgress?: (progress: ManifestProgress) => void,
  exclude: readonly string[] = DEFAULT_EXCLUDED_DIRECTORIES,
): Promise<DirManifest> {
  const excluded = new Set(exclude)
  const route = (file: File) => (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
  const kept = files.filter((file) => !isExcluded(pathParts(route(file)), excluded))
  return buildManifest(kept.map((file) => ({ file, path: route(file) })), root, onProgress)
}

/** Builds a manifest from a dropped directory, walking its entries. */
export async function manifestFromEntry(
  entry: FileSystemEntry,
  onProgress?: (progress: ManifestProgress) => void,
  exclude: readonly string[] = DEFAULT_EXCLUDED_DIRECTORIES,
): Promise<DirManifest> {
  const excluded = new Set(exclude)
  const files: Array<{ file: File, path: string }> = []
  const directories: string[] = []
  const skipped: DirSkipped[] = []
  let truncated = false
  const rootName = entry.name
  const rootPrefix = entry.name.replace(/\\/g, '/')

  const relativeOf = (absolute: string): string => {
    const clean = absolute.replace(/\\/g, '/').replace(/^\/+/, '')
    return rootPrefix && clean.startsWith(`${rootPrefix}/`) ? clean.slice(rootPrefix.length + 1) : clean
  }

  const walk = async (current: FileSystemEntry, prefix: string): Promise<void> => {
    if (files.length >= DIRECTORY_LIMITS.entries) {
      truncated = true
      return
    }
    if (current.isFile) {
      const file = await new Promise<File>((resolve, reject) => {
        (current as FileSystemFileEntry).file(resolve, reject)
      })
      const relative = relativeOf(`${prefix}${file.name}`)
      if (!relative) return
      if (isExcluded(pathParts(relative), excluded)) return
      if (file.size > DIRECTORY_LIMITS.singleFileBytes) {
        skipped.push({ path: relative, size: file.size, reason: 'too-large' })
        return
      }
      files.push({ file, path: `${prefix}${file.name}` })
      return
    }
    if (!current.isDirectory) return
    if (prefix && isExcluded([current.name], excluded)) return
    const directory = (current as FileSystemDirectoryEntry)
    const reader = directory.createReader()
    const readBatch = (): Promise<FileSystemEntry[]> => new Promise((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    const children: FileSystemEntry[] = []
    while (true) {
      const batch = await readBatch()
      if (!batch.length) break
      children.push(...batch)
    }
    const directoryPath = relativeOf(`${prefix}${current.name}`)
    if (!children.length && directoryPath) directories.push(directoryPath)
    for (const child of children) await walk(child, `${prefix}${current.name}/`)
  }
  await walk(entry, '')
  const manifest = await buildManifest(files, rootName, onProgress, skipped, directories)
  if (truncated) manifest.truncated = true
  return manifest
}

async function buildManifest(
  files: readonly { file: File, path: string }[],
  root: string,
  onProgress?: (progress: ManifestProgress) => void,
  initialSkipped: DirSkipped[] = [],
  directories: string[] = [],
): Promise<DirManifest> {
  if (files.length > DIRECTORY_LIMITS.entries) throw new Error('too-many-files')
  const entries: DirEntry[] = []
  const skipped = [...initialSkipped]
  const map = new Map<string, File>()
  let hashed = 0
  const rootPrefix = root.replace(/\\/g, '/')
  for (const item of files) {
    const absolute = item.path.replace(/\\/g, '/').replace(/^\/+/, '')
    // The picker and the drop walker both write the folder's own name into every path. It is the
    // root's name, not a directory inside the comparison, so it is removed once here rather than
    // compared as if the two sides were two different folders called "left" and "right".
    const relative = rootPrefix && absolute.startsWith(`${rootPrefix}/`)
      ? absolute.slice(rootPrefix.length + 1)
      : absolute
    if (!relative) continue
    if (item.file.size > DIRECTORY_LIMITS.singleFileBytes) {
      skipped.push({ path: relative, size: item.file.size, reason: 'too-large' })
      continue
    }
    if (hashed + item.file.size > DIRECTORY_LIMITS.totalBytes) throw new Error('too-much-data')
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    hashed += bytes.byteLength
    entries.push({ path: relative, size: item.file.size, sha256: await sha256Hex(bytes) })
    map.set(relative, item.file)
    onProgress?.({ files: entries.length, bytes: hashed, label: relative })
  }
  entries.sort((a, b) => a.path.localeCompare(b.path))
  const manifest: DirManifest = { root, entries }
  const emptyDirs = [...new Set(directories)].filter((dir) => dir && !entries.some((entry) => entry.path === dir))
  if (emptyDirs.length) {
    for (const dir of emptyDirs.sort()) entries.push({ path: dir, size: 0, sha256: '', isDir: true })
    entries.sort((a, b) => a.path.localeCompare(b.path))
    manifest.directories = emptyDirs
  }
  if (skipped.length) manifest.skipped = skipped
  manifestFiles.set(manifest, map)
  return manifest
}