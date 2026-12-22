/** Backup file formatting, archive limits and attachment verification helpers. */
import type { MarkdownBackupNoteEntry } from '@shared/backup-format'
import type { Env } from '../env'
import { LIMITS } from '@shared/constants'
import { formatBytes } from '@shared/byte-format'
import { truncateText } from '@shared/text-utils'
import { estimateZipSizeFromSizes } from '@shared/zip'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { safeAttachmentMime } from '../lib/image'
import { hasAttachmentStorage, isAttachmentObjectStorage, readAttachmentObjectStream } from '../attachments/backend'
import { attachmentObjectKey } from '../attachments/keys'
import type { BackupFile, BackupFileKind } from './snapshot'

export interface AttachmentSnapshotRow {
  id: string
  user_id: string
  note_id: string | null
  filename: string
  mime: string
  size: number
  sha256: string
  object_key: string | null
  storage: string
  encryption: 'none' | 'note-lock-v1'
  plaintext_size: number | null
  created_at: number
}

export function assertArchiveSizesCanBeRestored(
  files: readonly { path: string; byteLength: number }[],
): void {
  if (files.length > LIMITS.importArchiveEntriesMax) {
    throw ApiError.tooLarge(
      `The complete backup contains ${files.length} files, exceeding the restore limit of ${LIMITS.importArchiveEntriesMax}`,
    )
  }
  const expandedBytes = files.reduce((sum, file) => sum + file.byteLength, 0)
  if (!Number.isSafeInteger(expandedBytes) || expandedBytes > LIMITS.importArchiveExpandedMaxBytes) {
    throw ApiError.tooLarge(
      `Use folder restore when a backup exceeds ${formatBytes(LIMITS.importArchiveExpandedMaxBytes)}`,
    )
  }
  if (estimateZipSizeFromSizes(files) > LIMITS.importUploadMaxBytes) {
    throw ApiError.tooLarge(
      `Use folder restore when a backup exceeds ${formatBytes(LIMITS.importUploadMaxBytes)}`,
    )
  }
}

export function assertBundleCanBeRestored(bundle: Uint8Array): void {
  assertBundleByteLengthCanBeRestored(bundle.byteLength)
}

export function assertBundleByteLengthCanBeRestored(byteLength: number): void {
  if (byteLength > LIMITS.importBundleMaxBytes) {
    throw ApiError.tooLarge(
      `The JSON export exceeds ${formatBytes(LIMITS.importBundleMaxBytes)} restore limit`,
    )
  }
}

export async function openVerifiedAttachment(
  env: Env,
  row: AttachmentSnapshotRow,
): Promise<ReadableStream<Uint8Array>> {
  if (!isAttachmentObjectStorage(row.storage) || !hasAttachmentStorage(env, row.storage)) {
    throw new Error(`Attachment storage is unavailable: ${row.filename}`)
  }
  const object = await readAttachmentObjectStream(env, row.storage, attachmentObjectKey(row))
  if (!object) throw new Error(`Attachment data is missing: ${row.filename}`)
  if (object.size !== null && object.size !== row.size) {
    await object.body.cancel().catch(() => {})
    throw new Error(`Attachment checksum does not match: ${row.filename}`)
  }
  if (object.metadata?.sha256 && object.metadata.sha256 !== row.sha256) {
    await object.body.cancel().catch(() => {})
    throw new Error(`Attachment checksum metadata does not match: ${row.filename}`)
  }
  const expectedMime = row.encryption === 'note-lock-v1' ? 'application/octet-stream' : row.mime
  if (object.metadata?.mime && object.metadata.mime !== expectedMime) {
    await object.body.cancel().catch(() => {})
    throw new Error(`Attachment type metadata does not match: ${row.filename}`)
  }
  return verifyAttachmentStream(object.body, row)
}

function verifyAttachmentStream(
  source: ReadableStream<Uint8Array>,
  row: AttachmentSnapshotRow,
): ReadableStream<Uint8Array> {
  const digest = new crypto.DigestStream('SHA-256')
  const digestWriter = digest.getWriter()
  const prefixLimit = 64 * 1024
  let prefix = new Uint8Array(0)
  let bytes = 0

  const fail = async (message: string): Promise<never> => {
    await digestWriter.abort(message).catch(() => {})
    throw new Error(message)
  }

  return source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      bytes += chunk.byteLength
      if (bytes > row.size) await fail(`Attachment size does not match: ${row.filename}`)
      if (prefix.byteLength < prefixLimit) {
        const take = Math.min(prefixLimit - prefix.byteLength, chunk.byteLength)
        const next = new Uint8Array(prefix.byteLength + take)
        next.set(prefix)
        next.set(chunk.subarray(0, take), prefix.byteLength)
        prefix = next
      }
      await digestWriter.write(chunk)
      controller.enqueue(chunk)
    },
    async flush() {
      if (bytes !== row.size) await fail(`Attachment size does not match: ${row.filename}`)
      if (row.encryption === 'note-lock-v1') {
        if (![73, 75, 65, 49].every((byte, index) => prefix[index] === byte)) {
          await fail(`Attachment encryption envelope is invalid: ${row.filename}`)
        }
      } else if (safeAttachmentMime(prefix, row.mime) !== row.mime) {
        await fail(`Attachment type metadata does not match: ${row.filename}`)
      }
      await digestWriter.close()
      const actual = bytesToHex(new Uint8Array(await digest.digest))
      if (actual !== row.sha256) {
        throw new Error(`Attachment checksum does not match: ${row.filename}`)
      }
    },
  }))
}

export function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
}

export function validateAttachmentRow(row: AttachmentSnapshotRow): void {
  if (!/^[0-9a-hjkmnp-tv-z]{26}$/.test(row.id)) throw new Error('Attachment metadata contains an invalid ID')
  if (!row.filename || row.filename.length > 180) throw new Error(`Invalid attachment filename: ${row.id}`)
  if (!Number.isSafeInteger(row.size) || row.size < 0) {
    throw new Error(`Invalid attachment size: ${row.filename}`)
  }
  if (row.encryption === 'note-lock-v1') {
    if (
      !Number.isSafeInteger(row.plaintext_size) ||
      row.plaintext_size! < 0 ||
      row.plaintext_size! > LIMITS.attachmentMaxBytes ||
      row.size !== row.plaintext_size! + LIMITS.noteAttachmentEnvelopeOverheadBytes ||
      row.size > LIMITS.attachmentMaxBytes + LIMITS.noteAttachmentEnvelopeOverheadBytes
    ) {
      throw new Error(`Invalid encrypted attachment size: ${row.filename}`)
    }
  } else if (row.encryption !== 'none' || row.plaintext_size !== null || row.size > LIMITS.attachmentMaxBytes) {
    throw new Error(`Invalid attachment metadata: ${row.filename}`)
  }
  if (!/^[0-9a-f]{64}$/.test(row.sha256)) throw new Error(`Invalid attachment checksum: ${row.filename}`)
  if (!isAttachmentObjectStorage(row.storage)) throw new Error(`Invalid attachment storage type: ${row.filename}`)
}

const encoder = new TextEncoder()

export async function staticFile(
  path: string,
  text: string,
  contentType: string,
  kind: BackupFileKind,
): Promise<BackupFile> {
  const bytes = encoder.encode(text)
  return staticFileAsync(path, bytes, contentType, kind)
}

export async function staticFileAsync(
  path: string,
  bytes: Uint8Array,
  contentType: string,
  kind: BackupFileKind,
): Promise<BackupFile> {
  const sha256 = await sha256Hex(bytes)
  return {
    path,
    byteLength: bytes.byteLength,
    sha256,
    contentType,
    kind,
    open: async () => streamBytes(bytes),
  }
}

export interface BackupFolderPath {
  path: string
  names: string[]
}

export function buildFolderPaths(folders: { id: string; parentId: string | null; name: string }[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const cache = new Map<string, BackupFolderPath>()
  const resolve = (id: string, visiting = new Set<string>()): BackupFolderPath => {
    if (cache.has(id)) return cache.get(id)!
    const folder = byId.get(id)
    if (!folder || visiting.has(id) || visiting.size >= LIMITS.folderDepthMax) {
      return { path: '', names: [] }
    }
    const next = new Set(visiting).add(id)
    const parent = folder.parentId
      ? resolve(folder.parentId, next)
      : { path: '', names: [] }
    const segment = safeSegment(folder.name)
    const value = {
      path: parent.path ? `${parent.path}/${segment}` : segment,
      names: [...parent.names, folder.name],
    }
    cache.set(id, value)
    return value
  }
  for (const folder of folders) resolve(folder.id)
  return cache
}

export function safeSegment(name: string): string {
  const normalized = name
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/[\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  const cleaned = truncateText(normalized, 80).replace(/[\s.]+$/g, '')
  if (!cleaned) return 'Untitled'
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned)
    ? `_${cleaned}`
    : cleaned
}

export function relativeBackupUrl(fromFile: string, toFile: string): string {
  const from = fromFile.split('/').slice(0, -1)
  const to = toFile.split('/')
  let common = 0
  while (common < from.length && common < to.length && from[common] === to[common]) common++
  const parts = [
    ...Array.from({ length: from.length - common }, () => '..'),
    ...to.slice(common),
  ]
  return parts.map((part) => part === '..' ? part : encodeURIComponent(part)).join('/')
}

export function formatStamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const ms = String(date.getUTCMilliseconds()).padStart(3, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}-${ms}`
}

export function readme(
  stamp: string,
  notes: readonly MarkdownBackupNoteEntry[],
  attachments: number,
): string {
  const active = notes.filter((note) => note.state === 'notes').length
  const archived = notes.filter((note) => note.state === 'archived').length
  const trash = notes.filter((note) => note.state === 'trash').length
  return `Inkstone Markdown backup\n\nSnapshot (UTC): ${stamp}\nTotal notes: ${notes.length}\nActive: ${active}\nArchived: ${archived}\nTrash: ${trash}\nAttachments: ${attachments}\n\nnotes/ contains ordinary notes in their folder hierarchy.\narchived/ contains archived notes in their folder hierarchy.\ntrash/ contains trashed notes in their folder hierarchy.\nattachments/ contains referenced files in their original bytes; the checksum in each filename prevents collisions.\nmanifest.json records note state, timestamps, paths, and checksums.\ntemplates.json holds the account's own template library, when it has one.\nautomation.json holds the account's automation choices and their settings, when it has one.
subscriptions.json holds the subscription app's plans, receipts, reminder rules and label registry — but never a notification channel credential, so a restored account has to reconnect those.
todos.json holds the to-do app's tasks, lists, tags, steps, alarms, history, worklog and habits — but never a published calendar feed address or a mail-to-task address, since either would be a way into the account that keeps working after a restore, so both are re-created in Settings. Task files themselves do not travel in this archive, so a task's files come back only when the account still holds them, and a timer or habit that was still running when the snapshot was taken comes back stopped.\nyoutube.json holds the account's saved YouTube tags, videos, channels and playlists. Deployment settings, API keys and quota usage are never included.\n\nRestore this ZIP directly in Inkstone. For a backup larger than the browser upload limit, extract it and select the extracted folder instead.\nA backup is valid only when its COMPLETE file is present and matches manifest.json.\n`
}
