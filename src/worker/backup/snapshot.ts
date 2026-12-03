/** Produces restorable JSON, readable Markdown, and attachment files for every backup target. */
import {
  backupAttachmentPath,
  backupAutomationPath,
  backupCompleteBody,
  backupCompletePath,
  backupManifestPath,
  backupCalendarPath,
  backupScriptsHubPath,
  backupMusicPath,
  backupReaderPath,
  backupInknotePath,
  backupSubscriptionsPath,
  backupRssPath,
  backupTemplatesPath,
  backupTodosPath,
  backupYouTubePath,
  parseMarkdownBackupManifest,
  type MarkdownBackupAttachmentEntry,
  type MarkdownBackupManifest,
  type MarkdownBackupNoteEntry,
  type MarkdownBackupNoteState,
  MARKDOWN_BACKUP_FORMAT,
  MARKDOWN_BACKUP_VERSION,
} from '@shared/backup-format'
import { APP_VERSION, LIMITS, mergeSettings } from '@shared/constants'
import { exportRssBackup } from '@shared/rss/backup'
import { formatBytes } from '@shared/byte-format'
import { extractAttachmentIds } from '@shared/markdown-utils'
import { truncateText } from '@shared/text-utils'
import { quickAddLibraryFromStored } from '@shared/quickadd'
import type { ExportBundle } from '@shared/types'
import { estimateZipSizeFromSizes } from '@shared/zip'
import {
  hasAttachmentStorage,
  isAttachmentObjectStorage,
  readAttachmentObjectStream,
} from '../attachments/backend'
import { readBackupTemplates } from './templates'
import { readBackupQuickAdd } from './quickadd'
import { readBackupSubscriptions } from '../subscriptions/backup'
import { readBackupTodos } from '../todos/backup'
import { readBackupMusic } from '../music/backup'
import { readBackupReader } from '../reader/backup'
import { readBackupInknote } from '../inknote/backup'
import { readBackupCalendar } from '../calendar/backup'
import { readBackupYouTube } from '../youtube/backup'
import { readBackupScriptsHub } from '../scriptshub/backup'
import { readBackupEmail } from '../email/backup'
import { loadRssLibrary, loadServerRssArticleBackup } from '../lib/rss-store'
import { attachmentObjectKey } from '../attachments/keys'
import { storedObject } from '../lib/json'
import { NOTE_COLUMNS_FULL, NOTE_CONTENT_COLUMNS, toFolder, toNote, toTag, type FolderRow, type NoteRow, type TagRow } from '../db/rows'
import type { Env } from '../env'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { safeAttachmentMime } from '../lib/image'

export type BackupFileKind = 'note' | 'attachment' | 'readme' | 'manifest' | 'complete' | 'templates' | 'automation' | 'subscriptions' | 'rss' | 'todos' | 'music' | 'reader' | 'calendar' | 'youtube' | 'scriptshub' | 'email' | 'email-attachment' | 'email-raw-mime' | 'inknote'

export interface BackupFile {
  path: string
  byteLength: number
  sha256: string
  contentType: string
  kind: BackupFileKind
  open: () => Promise<ReadableStream<Uint8Array>>
}

export interface MaterializedBackupFile {
  path: string
  body: Uint8Array
  contentType: string
}

export interface Snapshot {
  payloadFiles: BackupFile[]
  manifestFile: BackupFile
  completeFile: BackupFile
  noteCount: number
  attachmentCount: number
  bytes: number
  stamp: string
  createdAt: Date
  nextAfterId: string | null
}

export interface SnapshotOptions {
  afterId?: string
  snapshot?: string
  maxBytes?: number
  includeAuxiliary?: boolean
}

interface AttachmentSnapshotRow {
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


const encoder = new TextEncoder()
const NOTE_PAGE_SIZE = 100
export const BACKUP_SHARD_TARGET_BYTES = 48 * 1024 * 1024
const ATTACHMENT_LOOKUP_BATCH = 200
const ATTACHMENT_REFERENCE_RE =
  /(?:https?:\/\/[^/\s<>"']+)?\/api\/files\/([0-9a-hjkmnp-tv-z]{26})(?=$|[\s>)\]"'?#])/g

export async function buildSnapshot(env: Env, userId: string, options: SnapshotOptions = {}): Promise<Snapshot> {
  const folderResult = await env.DB.prepare(
    `SELECT f.id, f.parent_id, f.name, f.icon, f.color, f.position, f.created_at, f.updated_at
       FROM folders f WHERE f.user_id = ?1 ORDER BY f.position ASC, f.id ASC`,
  ).bind(userId).all<FolderRow>()
  const folders = folderResult.results.map(toFolder)
  const folderPaths = buildFolderPaths(folders)
  const attachmentsById = new Map<string, AttachmentSnapshotRow>()

  const attachmentPathByHash = new Map<string, string>()
  const attachmentPathById = new Map<string, string>()
  const selectedAttachmentsByHash = new Map<string, AttachmentSnapshotRow>()
  const selectedEncryptedAttachmentsById = new Map<string, AttachmentSnapshotRow>()
  const usedAttachmentPaths = new Set<string>()

  const now = new Date()
  const stamp = options.snapshot ?? formatStamp(now)
  const noteFiles: BackupFile[] = []
  const noteEntries: MarkdownBackupNoteEntry[] = []
  const usedPaths = new Set<string>()
  const includeAuxiliary = options.includeAuxiliary ?? true
  const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY
  let estimatedBytes = 0
  let hasMore = false
  let afterId = options.afterId ?? ''

  notePages: while (true) {
    const page = await env.DB.prepare(
      `SELECT ${NOTE_CONTENT_COLUMNS}, n.is_encrypted FROM notes n
        WHERE n.user_id = ?1 AND n.id > ?2 ORDER BY n.id ASC LIMIT ?3`,
    ).bind(userId, afterId, NOTE_PAGE_SIZE + 1).all<NoteRow>()
    const pageRows = page.results.slice(0, NOTE_PAGE_SIZE)
    if (!pageRows.length) break
    hasMore = page.results.length > NOTE_PAGE_SIZE

    const missingAttachmentIds = new Set<string>()
    const lockedNoteIds: string[] = []
    for (const row of pageRows) {
      if (row.is_encrypted === 1) {
        lockedNoteIds.push(row.id)
        continue
      }
      for (const id of extractAttachmentIds(row.content)) {
        if (!attachmentsById.has(id)) missingAttachmentIds.add(id)
      }
    }
    await loadReferencedAttachments(env.DB, userId, missingAttachmentIds, attachmentsById)
    const lockedAttachmentIdsByNote = await loadLockedNoteAttachments(
      env.DB,
      userId,
      lockedNoteIds,
      attachmentsById,
    )

    for (const row of pageRows) {
      const note = toNote(row)
      const isEncrypted = row.is_encrypted === 1
      const noteAttachmentIds = isEncrypted
        ? lockedAttachmentIdsByNote.get(row.id) ?? new Set<string>()
        : new Set(extractAttachmentIds(note.content))
      const addedAttachments = new Set<string>()
      let addedAttachmentBytes = 0
      for (const id of noteAttachmentIds) {
        const attachment = attachmentsById.get(id)
        if (!attachment) continue
        const key = isEncrypted ? `id:${id}` : `hash:${attachment.sha256}`
        if (addedAttachments.has(key)) continue
        if (!isEncrypted && selectedAttachmentsByHash.has(attachment.sha256)) continue
        addedAttachments.add(key)
        addedAttachmentBytes += attachment.size
      }
      const estimatedNoteBytes = encoder.encode(note.content).byteLength + addedAttachmentBytes + 2048
      if (noteFiles.length && estimatedBytes + estimatedNoteBytes > maxBytes) {
        afterId = noteEntries.at(-1)?.id ?? afterId
        hasMore = true
        break notePages
      }
      if (!noteFiles.length && estimatedBytes + estimatedNoteBytes > maxBytes) {
        throw ApiError.tooLarge('A single note and its attachments exceed the backup shard limit')
      }
      estimatedBytes += estimatedNoteBytes
      for (const id of noteAttachmentIds) {
        const attachment = attachmentsById.get(id)
        if (!attachment) {
          throw new Error(`A referenced attachment is missing from the database: ${id}`)
        }
        validateAttachmentRow(attachment)
        if (isEncrypted) {
          if (attachment.encryption !== 'note-lock-v1' || attachment.note_id !== row.id) {
            throw new Error(`A locked note contains an invalid attachment: ${id}`)
          }
          if (!selectedEncryptedAttachmentsById.has(id)) {
            selectedEncryptedAttachmentsById.set(id, attachment)
            attachmentPathById.set(id, planAttachmentPath(attachment, usedAttachmentPaths))
          }
          continue
        }
        if (attachment.encryption !== 'none') {
          throw new Error(`An ordinary note references an encrypted attachment: ${id}`)
        }
        if (!selectedAttachmentsByHash.has(attachment.sha256)) {
          selectedAttachmentsByHash.set(attachment.sha256, attachment)
          const path = planAttachmentPath(attachment, usedAttachmentPaths)
          attachmentPathByHash.set(attachment.sha256, path)
          attachmentPathById.set(id, path)
        } else {
          attachmentPathById.set(id, attachmentPathByHash.get(attachment.sha256)!)
        }
      }

      const state: MarkdownBackupNoteState = note.deletedAt
        ? 'trash'
        : note.isArchived ? 'archived' : 'notes'
      const folderInfo = note.folderId ? folderPaths.get(note.folderId) : undefined
      const folder = folderInfo?.path ?? ''
      const base = `${safeSegment(note.title || 'Untitled note')}--${note.id.slice(-8)}`
      let path = `${state}/${folder ? `${folder}/` : ''}${base}.md`
      let suffix = 2
      while (usedPaths.has(path.toLowerCase())) {
        path = `${state}/${folder ? `${folder}/` : ''}${base}-${suffix++}.md`
      }
      usedPaths.add(path.toLowerCase())

      const rendered = isEncrypted
        ? note.content
        : renderNoteBody(note.content, path, attachmentPathById, noteAttachmentIds)
      const bytes = encoder.encode(rendered)
      const sha256 = await sha256Hex(bytes)
      const attachmentHashes = [...new Set(
        [...noteAttachmentIds].map((id) => attachmentsById.get(id)!.sha256),
      )].sort()
      const entry: MarkdownBackupNoteEntry = {
        id: note.id,
        path,
        title: note.title,
        folder: folderInfo?.names ?? [],
        attachmentHashes,
        state,
        archived: note.isArchived,
        bytes: bytes.byteLength,
        sha256,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
        deletedAt: note.deletedAt,
        ...(isEncrypted ? { isEncrypted: true } : {}),
      }
      noteEntries.push(entry)
      noteFiles.push({
        path,
        byteLength: bytes.byteLength,
        sha256,
        contentType: 'text/markdown; charset=utf-8',
        kind: 'note',
        open: () => openPlannedNote(
          env,
          userId,
          row.id,
          row.rev,
          path,
          sha256,
          attachmentPathById,
          noteAttachmentIds,
          isEncrypted,
        ),
      })
    }

    afterId = pageRows.at(-1)!.id
    if (!hasMore) break
  }

  const selectedAttachmentRows = [
    ...selectedAttachmentsByHash.values(),
    ...selectedEncryptedAttachmentsById.values(),
  ].sort((a, b) => a.sha256.localeCompare(b.sha256) || a.id.localeCompare(b.id))

  const attachmentEntries: MarkdownBackupAttachmentEntry[] = selectedAttachmentRows.map((row) => ({
    path: attachmentPathById.get(row.id)!,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    sha256: row.sha256,
    createdAt: row.created_at,
    ...(row.encryption === 'note-lock-v1'
      ? {
        id: row.id,
        noteId: row.note_id!,
        encryption: 'note-lock-v1' as const,
        plaintextSize: row.plaintext_size!,
      }
      : {}),
  }))
  const attachmentFiles: BackupFile[] = selectedAttachmentRows.map((row) => ({
    path: attachmentPathById.get(row.id)!,
    byteLength: row.size,
    sha256: row.sha256,
    contentType: row.encryption === 'note-lock-v1' ? 'application/octet-stream' : row.mime,
    kind: 'attachment',
    open: () => openVerifiedAttachment(env, row),
  }))

  const readmeFile = await staticFile(
    'README.txt',
    readme(stamp, noteEntries, attachmentEntries.length),
    'text/plain; charset=utf-8',
    'readme',
  )
  const libraryText = includeAuxiliary ? await readBackupTemplates(env.DB, userId) : null
  const templatesFile = libraryText === null
    ? null
    : await staticFile(
      backupTemplatesPath(stamp),
      libraryText,
      'application/json; charset=utf-8',
      'templates',
    )
  const automationText = includeAuxiliary ? await readBackupQuickAdd(env.DB, userId) : null
  const automationFile = automationText === null
    ? null
    : await staticFile(
      backupAutomationPath(stamp),
      automationText,
      'application/json; charset=utf-8',
      'automation',
    )
  const subscriptionsText = includeAuxiliary ? await readBackupSubscriptions(env.DB, userId) : null
  const subscriptionsFile = subscriptionsText === null
    ? null
    : await staticFile(
      backupSubscriptionsPath(stamp),
      subscriptionsText,
      'application/json; charset=utf-8',
      'subscriptions',
    )
  let rssText: string | null = null
  if (includeAuxiliary) {
    const rss = await loadRssLibrary(env.DB, userId)
    if (rss.library) {
      const articles = await loadServerRssArticleBackup(env.DB, userId, false)
      rssText = exportRssBackup(rss.library, articles)
    }
  }
  const rssFile = rssText === null
    ? null
    : await staticFile(
      backupRssPath(stamp),
      rssText,
      'application/json; charset=utf-8',
      'rss',
    )
  const todosText = includeAuxiliary ? await readBackupTodos(env.DB, userId) : null
  const todosFile = todosText === null
    ? null
    : await staticFile(
      backupTodosPath(stamp),
      todosText,
      'application/json; charset=utf-8',
      'todos',
    )
  const musicText = includeAuxiliary ? await readBackupMusic(env.DB, userId) : null
  const musicFile = musicText === null
    ? null
    : await staticFile(
      backupMusicPath(stamp),
      musicText,
      'application/json; charset=utf-8',
      'music',
    )
  const inknoteText = includeAuxiliary ? await readBackupInknote(env, userId) : null
  const inknoteFile = inknoteText === null
    ? null
    : await staticFile(
      backupInknotePath(stamp),
      inknoteText,
      'application/json; charset=utf-8',
      'inknote',
    )
  const readerText = includeAuxiliary ? await readBackupReader(env.DB, userId) : null
  const readerFile = readerText === null
    ? null
    : await staticFile(
      backupReaderPath(stamp),
      readerText,
      'application/json; charset=utf-8',
      'reader',
    )
  const calendarText = includeAuxiliary ? await readBackupCalendar(env.DB, userId) : null
  const calendarFile = calendarText === null
    ? null
    : await staticFile(
      backupCalendarPath(stamp),
      calendarText,
      'application/json; charset=utf-8',
      'calendar',
    )
  const youtubeText = includeAuxiliary ? await readBackupYouTube(env.DB, userId) : null
  const youtubeFile = youtubeText === null
    ? null
    : await staticFile(
      backupYouTubePath(stamp),
      youtubeText,
      'application/json; charset=utf-8',
      'youtube',
    )
  const scriptsHubText = includeAuxiliary ? await readBackupScriptsHub(env, userId) : null
  const scriptsHubFile = scriptsHubText === null
    ? null
    : await staticFile(
      backupScriptsHubPath(stamp),
      scriptsHubText,
      'application/json; charset=utf-8',
      'scriptshub',
    )
  const settingsRow = includeAuxiliary
    ? await env.DB.prepare(
      `SELECT settings FROM users WHERE id = ?1`,
    ).bind(userId).first<{ settings: string }>()
    : null
  const emailBackup = mergeSettings(storedObject(settingsRow?.settings ?? '{}')).emailBackup
  const emailResult = includeAuxiliary && emailBackup.enabled
    ? await readBackupEmail(env, userId, {
      includeAttachments: emailBackup.includeAttachments,
      snapshot: stamp,
    })
    : null
  const emailFile = emailResult?.file ?? null
  const manifest: MarkdownBackupManifest = {
    format: MARKDOWN_BACKUP_FORMAT,
    version: MARKDOWN_BACKUP_VERSION,
    appVersion: APP_VERSION,
    createdAt: now.toISOString(),
    snapshot: stamp,
    notes: noteEntries,
    attachments: attachmentEntries,
    templates: templatesFile
      ? { path: templatesFile.path, bytes: templatesFile.byteLength, sha256: templatesFile.sha256 }
      : undefined,
    automation: automationFile
      ? { path: automationFile.path, bytes: automationFile.byteLength, sha256: automationFile.sha256 }
      : undefined,
    subscriptions: subscriptionsFile
      ? { path: subscriptionsFile.path, bytes: subscriptionsFile.byteLength, sha256: subscriptionsFile.sha256 }
      : undefined,
    rss: rssFile
      ? { path: rssFile.path, bytes: rssFile.byteLength, sha256: rssFile.sha256 }
      : undefined,
    todos: todosFile
      ? { path: todosFile.path, bytes: todosFile.byteLength, sha256: todosFile.sha256 }
      : undefined,
    music: musicFile
      ? { path: musicFile.path, bytes: musicFile.byteLength, sha256: musicFile.sha256 }
      : undefined,
    reader: readerFile
      ? { path: readerFile.path, bytes: readerFile.byteLength, sha256: readerFile.sha256 }
      : undefined,
    calendar: calendarFile
      ? { path: calendarFile.path, bytes: calendarFile.byteLength, sha256: calendarFile.sha256 }
      : undefined,
    youtube: youtubeFile
      ? { path: youtubeFile.path, bytes: youtubeFile.byteLength, sha256: youtubeFile.sha256 }
      : undefined,
    scriptshub: scriptsHubFile
      ? { path: scriptsHubFile.path, bytes: scriptsHubFile.byteLength, sha256: scriptsHubFile.sha256 }
      : undefined,
    inknote: inknoteFile
      ? { path: inknoteFile.path, bytes: inknoteFile.byteLength, sha256: inknoteFile.sha256 }
      : undefined,
    email: emailFile
      ? {
        path: emailFile.path,
        bytes: emailFile.byteLength,
        sha256: emailFile.sha256,
        includesAttachments: emailResult!.includesAttachments,
      }
      : undefined,
  }
  if (!parseMarkdownBackupManifest(manifest)) {
    throw new Error('The backup contains metadata that cannot be restored safely')
  }
  const manifestFile = await staticFileAsync(
    backupManifestPath(stamp),
    encoder.encode(JSON.stringify(manifest, null, 2)),
    'application/json; charset=utf-8',
    'manifest',
  )
  if (manifestFile.byteLength > LIMITS.importUploadMaxBytes) {
    throw new Error(`The backup manifest exceeds ${formatBytes(LIMITS.importUploadMaxBytes)}`)
  }
  const completeFile = await staticFile(
    backupCompletePath(stamp),
    backupCompleteBody(manifestFile.sha256),
    'text/plain; charset=utf-8',
    'complete',
  )
  const payloadFiles: BackupFile[] = [
    ...noteFiles,
    ...attachmentFiles,
    readmeFile,
    ...(templatesFile ? [templatesFile] : []),
    ...(automationFile ? [automationFile] : []),
    ...(subscriptionsFile ? [subscriptionsFile] : []),
    ...(rssFile ? [rssFile] : []),
    ...(todosFile ? [todosFile] : []),
    ...(musicFile ? [musicFile] : []),
    ...(readerFile ? [readerFile] : []),
    ...(calendarFile ? [calendarFile] : []),
    ...(youtubeFile ? [youtubeFile] : []),
    ...(scriptsHubFile ? [scriptsHubFile] : []),
    ...(inknoteFile ? [inknoteFile] : []),
    ...(emailFile ? [emailFile] : []),
    ...(emailResult?.attachments ?? []),
  ]
  const allFiles = [...payloadFiles, manifestFile, completeFile]

  return {
    payloadFiles,
    manifestFile,
    completeFile,
    noteCount: noteEntries.length,
    attachmentCount: attachmentEntries.length,
    bytes: allFiles.reduce((sum, file) => sum + file.byteLength, 0),
    stamp,
    createdAt: now,
    nextAfterId: hasMore ? afterId : null,
  }
}

async function loadReferencedAttachments(
  db: D1Database,
  userId: string,
  ids: ReadonlySet<string>,
  target: Map<string, AttachmentSnapshotRow>,
): Promise<void> {
  const values = [...ids]
  for (let offset = 0; offset < values.length; offset += ATTACHMENT_LOOKUP_BATCH) {
    const chunk = values.slice(offset, offset + ATTACHMENT_LOOKUP_BATCH)
    const { results } = await db.prepare(
      `SELECT id, user_id, note_id, filename, mime, size, sha256, object_key, storage,
              encryption, plaintext_size, created_at
         FROM attachments
        WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`,
    ).bind(userId, JSON.stringify(chunk)).all<AttachmentSnapshotRow>()
    for (const row of results) target.set(row.id, row)
  }
}

/** Locked bodies carry no readable file ids, so their attachment rows are collected by ownership. */
async function loadLockedNoteAttachments(
  db: D1Database,
  userId: string,
  noteIds: readonly string[],
  target: Map<string, AttachmentSnapshotRow>,
): Promise<Map<string, Set<string>>> {
  const byNote = new Map<string, Set<string>>()
  for (let offset = 0; offset < noteIds.length; offset += ATTACHMENT_LOOKUP_BATCH) {
    const chunk = noteIds.slice(offset, offset + ATTACHMENT_LOOKUP_BATCH)
    const { results } = await db.prepare(
      `SELECT id, user_id, note_id, filename, mime, size, sha256, object_key, storage,
              encryption, plaintext_size, created_at
         FROM attachments
        WHERE user_id = ?1 AND scope = 'notes'
          AND note_id IN (SELECT value FROM json_each(?2))`,
    ).bind(userId, JSON.stringify(chunk)).all<AttachmentSnapshotRow>()
    for (const row of results) {
      target.set(row.id, row)
      if (!row.note_id) continue
      const ids = byNote.get(row.note_id) ?? new Set<string>()
      ids.add(row.id)
      byNote.set(row.note_id, ids)
    }
  }
  return byNote
}

function planAttachmentPath(row: AttachmentSnapshotRow, usedPaths: Set<string>): string {
  const filename = safeSegment(row.filename)
  let path = backupAttachmentPath(row.sha256, filename)
  if (usedPaths.has(path.toLowerCase())) {
    path = backupAttachmentPath(row.sha256, `${filename}--${row.id}`)
  }
  if (usedPaths.has(path.toLowerCase())) throw new Error(`Duplicate attachment backup path: ${path}`)
  usedPaths.add(path.toLowerCase())
  return path
}

export async function buildEmailExportSnapshot(
  env: Env,
  userId: string,
  accountId: string,
  scope: { folderId?: string; year?: number } = {},
): Promise<Snapshot> {
  const now = new Date()
  const stamp = formatStamp(now)
  const email = await readBackupEmail(env, userId, {
    includeAttachments: true,
    snapshot: stamp,
    accountId,
    ...(scope.folderId ? { folderId: scope.folderId } : {}),
    ...(scope.year !== undefined ? { year: scope.year } : {}),
  })
  if (!email.file) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
  const manifest: MarkdownBackupManifest = {
    format: MARKDOWN_BACKUP_FORMAT,
    version: MARKDOWN_BACKUP_VERSION,
    appVersion: APP_VERSION,
    createdAt: now.toISOString(),
    snapshot: stamp,
    notes: [],
    attachments: [],
    email: {
      path: email.file.path,
      bytes: email.file.byteLength,
      sha256: email.file.sha256,
      includesAttachments: email.includesAttachments,
    },
  }
  if (!parseMarkdownBackupManifest(manifest)) {
    throw new Error('The email export contains metadata that cannot be restored safely')
  }
  const manifestFile = await staticFileAsync(
    backupManifestPath(stamp),
    encoder.encode(JSON.stringify(manifest, null, 2)),
    'application/json; charset=utf-8',
    'manifest',
  )
  if (manifestFile.byteLength > LIMITS.importUploadMaxBytes) {
    throw new ApiError(413, 'email_export_too_large', 'The email export manifest is too large')
  }
  const completeFile = await staticFile(
    backupCompletePath(stamp),
    backupCompleteBody(manifestFile.sha256),
    'text/plain; charset=utf-8',
    'complete',
  )
  const payloadFiles: BackupFile[] = [email.file, ...email.attachments]
  const allFiles = [...payloadFiles, manifestFile, completeFile]
  return {
    payloadFiles,
    manifestFile,
    completeFile,
    noteCount: 0,
    attachmentCount: email.attachmentCount,
    bytes: allFiles.reduce((sum, file) => sum + file.byteLength, 0),
    stamp,
    createdAt: now,
    nextAfterId: null,
  }
}

export async function materializeSnapshot(snapshot: Snapshot): Promise<MaterializedBackupFile[]> {
  const files = [...snapshot.payloadFiles, snapshot.manifestFile, snapshot.completeFile]
  assertArchiveSizesCanBeRestored(files)
  const materialized: MaterializedBackupFile[] = []
  for (const file of files) {
    const body = await readBackupFile(file)
    if ((await sha256Hex(body)) !== file.sha256) {
      throw new Error(`Backup file changed while the archive was being created: ${file.path}`)
    }
    materialized.push({ path: file.path, body, contentType: file.contentType })
  }
  return materialized
}

async function readBackupFile(file: BackupFile): Promise<Uint8Array> {
  const reader = (await file.open()).getReader()
  const body = new Uint8Array(file.byteLength)
  let offset = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (offset + value.byteLength > body.byteLength) {
        throw new Error(`Backup source size changed: ${file.path}`)
      }
      body.set(value, offset)
      offset += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  if (offset !== body.byteLength) throw new Error(`Backup source size changed: ${file.path}`)
  return body
}

export async function buildJsonExport(env: Env, userId: string): Promise<Uint8Array> {
  const [folderRows, tagRows, userRows] = await env.DB.batch([
    env.DB.prepare(
      `SELECT f.id, f.parent_id, f.name, f.icon, f.color, f.position, f.created_at, f.updated_at
         FROM folders f WHERE f.user_id = ?1 AND f.deleted_at IS NULL ORDER BY f.position ASC`,
    ).bind(userId),
    env.DB.prepare(`SELECT t.id, t.name, t.color, t.created_at FROM tags t WHERE t.user_id = ?1`).bind(userId),
    env.DB.prepare(`SELECT login, name, quickadd FROM users WHERE id = ?1`).bind(userId),
  ])
  const user = (userRows.results[0] as { login: string; name: string; quickadd: string | null } | undefined) ?? null
  const quickadd = quickAddLibraryFromStored(user?.quickadd)
  const youtubeText = await readBackupYouTube(env.DB, userId)
  const scriptsHubText = await readBackupScriptsHub(env, userId)
  const metadata: Omit<ExportBundle, 'notes' | 'attachments'> = {
    format: 'inkstone-export',
    version: 1,
    exportedAt: Date.now(),
    user: { login: user?.login ?? 'unknown', name: user?.name ?? '' },
    folders: (folderRows as D1Result<FolderRow>).results.map(toFolder),
    tags: (tagRows as D1Result<TagRow>).results.map(toTag),
    ...(quickadd ? { quickadd } : {}),
    ...(youtubeText === null ? {} : { youtube: JSON.parse(youtubeText) as unknown }),
    ...(scriptsHubText === null ? {} : { scriptshub: JSON.parse(scriptsHubText) as unknown }),
  }
  const chunks: Uint8Array[] = []
  let byteLength = 0
  const append = (value: string) => {
    const chunk = encoder.encode(value)
    byteLength += chunk.byteLength
    assertBundleByteLengthCanBeRestored(byteLength)
    chunks.push(chunk)
  }

  append(`${JSON.stringify(metadata).slice(0, -1)},"notes":[`)
  let afterId = ''
  let firstNote = true
  while (true) {
    const page = await env.DB.prepare(
      `SELECT ${NOTE_COLUMNS_FULL} FROM notes n
        WHERE n.user_id = ?1 AND n.id > ?2 ORDER BY n.id ASC LIMIT ?3`,
    ).bind(userId, afterId, NOTE_PAGE_SIZE).all<NoteRow>()
    if (!page.results.length) break

    for (const row of page.results) {
      append(`${firstNote ? '' : ','}${JSON.stringify(toNote(row))}`)
      firstNote = false
    }

    afterId = page.results.at(-1)!.id
    if (page.results.length < NOTE_PAGE_SIZE) break
  }
  append('],"attachments":[]}')

  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  assertBundleCanBeRestored(bytes)
  return bytes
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

function assertBundleByteLengthCanBeRestored(byteLength: number): void {
  if (byteLength > LIMITS.importBundleMaxBytes) {
    throw ApiError.tooLarge(
      `The JSON export exceeds ${formatBytes(LIMITS.importBundleMaxBytes)} restore limit`,
    )
  }
}

function renderNoteBody(
  content: string,
  notePath: string,
  attachmentPaths: ReadonlyMap<string, string>,
  referencedIds: ReadonlySet<string>,
): string {
  return content.replace(ATTACHMENT_REFERENCE_RE, (match, id: string) => {
    if (!referencedIds.has(id)) return match
    const attachmentPath = attachmentPaths.get(id)
    return attachmentPath ? relativeBackupUrl(notePath, attachmentPath) : match
  })
}

async function openPlannedNote(
  env: Env,
  userId: string,
  noteId: string,
  expectedRev: number,
  notePath: string,
  expectedSha256: string,
  attachmentPaths: ReadonlyMap<string, string>,
  referencedIds: ReadonlySet<string>,
  isEncrypted: boolean,
): Promise<ReadableStream<Uint8Array>> {
  const row = await env.DB.prepare(
    `SELECT n.title, n.content FROM notes n
      WHERE n.user_id = ?1 AND n.id = ?2 AND n.rev = ?3`,
  ).bind(userId, noteId, expectedRev).first<{ title: string; content: string }>()
  if (!row) throw new Error(`A note changed while the backup was running: ${noteId}`)
  const bytes = encoder.encode(isEncrypted
    ? row.content
    : renderNoteBody(row.content, notePath, attachmentPaths, referencedIds))
  if ((await sha256Hex(bytes)) !== expectedSha256) {
    throw new Error(`A note changed while the backup was running: ${row.title}`)
  }
  return streamBytes(bytes)
}

async function openVerifiedAttachment(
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

function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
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

function validateAttachmentRow(row: AttachmentSnapshotRow): void {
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

async function staticFile(
  path: string,
  text: string,
  contentType: string,
  kind: BackupFileKind,
): Promise<BackupFile> {
  const bytes = encoder.encode(text)
  return staticFileAsync(path, bytes, contentType, kind)
}

async function staticFileAsync(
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

interface BackupFolderPath {
  path: string
  names: string[]
}

function buildFolderPaths(folders: { id: string; parentId: string | null; name: string }[]) {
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

function relativeBackupUrl(fromFile: string, toFile: string): string {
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

function readme(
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

