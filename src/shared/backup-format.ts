import { LIMITS } from './constants'
import { backupEmailPath } from './email/backup'
import { isNoteLockEnvelope } from './crypto'

export { backupEmailAttachmentPath, backupEmailPath, EMAIL_BACKUP_FORMAT, EMAIL_BACKUP_VERSION } from './email/backup'

export const MARKDOWN_BACKUP_FORMAT = 'inkstone-markdown-backup'
export const MARKDOWN_BACKUP_VERSION = 5 as const
/** Version 2 nested everything under snapshots/<stamp>/, version 3 flattened it and added the
 *  template library, version 4 added the automation library, and version 5 added the YouTube
 *  library. All earlier versions still restore. */
export type MarkdownBackupVersion = 2 | 3 | 4 | typeof MARKDOWN_BACKUP_VERSION
export const BACKUP_MANIFEST_NAME = 'manifest.json'
export const BACKUP_COMPLETE_NAME = 'COMPLETE'
export const BACKUP_TEMPLATES_NAME = 'templates.json'
export const BACKUP_AUTOMATION_NAME = 'automation.json'
/**
 * The subscription app's own data.
 *
 * A separate file rather than rows folded into the note tree, because a subscription is not a document:
 * it has no Markdown, no folder and no attachment, and a reader who unzips a backup should be able to
 * open this one in a spreadsheet and read their spending.
 */
export const BACKUP_SUBSCRIPTIONS_NAME = 'subscriptions.json'

export const BACKUP_RSS_NAME = 'rss.json'
/** The reader shelf's state and R2 object ledger; book bytes stay in the bucket backup. */
export const BACKUP_READER_NAME = 'reader.json'

/** The music library's metadata, never its audio objects. */
export const BACKUP_MUSIC_NAME = 'music.json'

/** The hand-written notebook: tables, pages, settings, templates, recordings and asset bytes. */
export const BACKUP_INKNOTE_NAME = 'inknote.json'

/**
 * The to-do app's own rows.
 *
 * One file for the whole app, in the shape a row dump takes, because a task is neither a document nor a
 * subscription: it has lists, tags, steps, alarms, a worklog and habits hanging off it, and every one of
 * them is written by its id. Splitting them across files would put the order a restore has to follow in
 * the archive's own layout rather than in the one module that owns the tables.
 */
export const BACKUP_TODOS_NAME = 'todos.json'
/** The calendar app's calendars, events and preferences, without remote credentials. */
export const BACKUP_CALENDAR_NAME = 'calendar.json'
/** ScriptsHub folders, snippets, revisions, disabled publications and embedded asset bytes. */
export const BACKUP_SCRIPTSHUB_NAME = 'scriptshub.json'

/** The account's saved YouTube tags, videos, channels and playlists, without deployment settings. */
export const BACKUP_YOUTUBE_NAME = 'youtube.json'

export type MarkdownBackupNoteState = 'notes' | 'archived' | 'trash'

export interface MarkdownBackupNoteEntry {
  id: string
  path: string
  title: string
  folder: string[]
  attachmentHashes: string[]
  state: MarkdownBackupNoteState
  archived: boolean
  bytes: number
  sha256: string
  createdAt: number
  updatedAt: number
  deletedAt: number | null
  /** Missing on backups written before locked notes existed; treated as false. */
  isEncrypted?: boolean
}

export interface MarkdownBackupAttachmentEntry {
  path: string
  filename: string
  mime: string
  size: number
  sha256: string
  createdAt: number
  /** Present together only for a note-lock-v1 envelope; ordinary attachments leave all four absent. */
  id?: string
  noteId?: string
  encryption?: 'note-lock-v1'
  plaintextSize?: number
}

export interface MarkdownBackupTemplatesEntry {
  path: string
  bytes: number
  sha256: string
}

/** One JSON document for the hand-written notebook, asset bytes included as base64. */
export type MarkdownBackupInknoteEntry = MarkdownBackupTemplatesEntry

export interface MarkdownBackupAutomationEntry {
  path: string
  bytes: number
  sha256: string
}

export interface MarkdownBackupSubscriptionsEntry {
  path: string
  bytes: number
  sha256: string
}

export interface MarkdownBackupRssEntry {
  path: string
  bytes: number
  sha256: string
}

export interface MarkdownBackupReaderEntry {
  path: string
  bytes: number
  sha256: string
}

export interface MarkdownBackupMusicEntry {
  path: string
  bytes: number
  sha256: string
}

export interface MarkdownBackupTodosEntry {
  path: string
  bytes: number
  sha256: string
}

export interface MarkdownBackupCalendarEntry {
  path: string
  bytes: number
  sha256: string
}

export interface MarkdownBackupYouTubeEntry {
  path: string
  bytes: number
  sha256: string
}

export type MarkdownBackupScriptsHubEntry = MarkdownBackupTemplatesEntry

export interface MarkdownBackupEmailEntry {
  path: string
  bytes: number
  sha256: string
  includesAttachments: boolean
}

export interface MarkdownBackupManifest {
  format: typeof MARKDOWN_BACKUP_FORMAT
  version: MarkdownBackupVersion
  appVersion: string
  createdAt: string
  snapshot: string
  notes: MarkdownBackupNoteEntry[]
  attachments: MarkdownBackupAttachmentEntry[]
  /** The account's own template library, absent from a backup taken before it was worth keeping. */
  templates?: MarkdownBackupTemplatesEntry
  /** The account's QuickAdd library, kept beside the templates it can call. */
  automation?: MarkdownBackupAutomationEntry
  /** The subscription app's plans, receipts and reminder rules. */
  subscriptions?: MarkdownBackupSubscriptionsEntry
  /** RSS subscriptions, reading marks and bounded server-side articles. */
  rss?: MarkdownBackupRssEntry
  /** The to-do app's tasks, lists, tags, steps, alarms, worklog, habits and their history. */
  todos?: MarkdownBackupTodosEntry
  music?: MarkdownBackupMusicEntry
  reader?: MarkdownBackupReaderEntry
  calendar?: MarkdownBackupCalendarEntry
  /** The saved YouTube library; deployment settings and quota state never travel. */
  youtube?: MarkdownBackupYouTubeEntry
  scriptshub?: MarkdownBackupScriptsHubEntry
  email?: MarkdownBackupEmailEntry
  /** The hand-written notebook, absent from a backup taken before it existed. */
  inknote?: MarkdownBackupInknoteEntry
}

const HASH_RE = /^[0-9a-f]{64}$/
const NOTE_ID_RE = /^[0-9a-hjkmnp-tv-z]{26}$/
const STAMP_RE = /^\d{8}-\d{6}-\d{3}$/
const ENCRYPTED_TITLE_MAX_LENGTH = LIMITS.noteLockTitleMaxBytes * 2 + 512

export function backupSnapshotDir(stamp: string): string {
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return `snapshots/${stamp}`
}

export function backupManifestPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_MANIFEST_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_MANIFEST_NAME
}

export function backupCompletePath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_COMPLETE_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_COMPLETE_NAME
}

export function backupTemplatesPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_TEMPLATES_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_TEMPLATES_NAME
}

export function backupAutomationPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_AUTOMATION_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_AUTOMATION_NAME
}

export function backupSubscriptionsPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_SUBSCRIPTIONS_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_SUBSCRIPTIONS_NAME
}

export function backupRssPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_RSS_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_RSS_NAME
}

export function backupTodosPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_TODOS_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_TODOS_NAME
}

export function backupMusicPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_MUSIC_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_MUSIC_NAME
}

export function backupReaderPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_READER_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_READER_NAME
}

export function backupInknotePath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_INKNOTE_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_INKNOTE_NAME
}

export function backupCalendarPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_CALENDAR_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_CALENDAR_NAME
}

export function backupYouTubePath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_YOUTUBE_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_YOUTUBE_NAME
}

export function backupScriptsHubPath(
  stamp: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (version === 2) return `${backupSnapshotDir(stamp)}/${BACKUP_SCRIPTSHUB_NAME}`
  if (!STAMP_RE.test(stamp)) throw new Error('Invalid backup snapshot name')
  return BACKUP_SCRIPTSHUB_NAME
}

export function backupAttachmentPath(sha256: string, filename: string): string {
  if (!HASH_RE.test(sha256)) throw new Error('Invalid attachment checksum')
  return `attachments/${sha256}--${filename}`
}

export function backupCompleteBody(
  manifestSha256: string,
  version: MarkdownBackupVersion = MARKDOWN_BACKUP_VERSION,
): string {
  if (!HASH_RE.test(manifestSha256)) throw new Error('Invalid manifest checksum')
  return `${MARKDOWN_BACKUP_FORMAT} v${version}\nmanifest-sha256 ${manifestSha256}\n`
}

export function completeManifestHash(value: string): string | null {
  const match = /^inkstone-markdown-backup v(?:2|3|4|5)\r?\nmanifest-sha256 ([0-9a-f]{64})\r?\n?$/.exec(value)
  return match?.[1] ?? null
}

export function parseMarkdownBackupManifest(value: unknown): MarkdownBackupManifest | null {
  if (!isRecord(value)) return null
  if (
    value.format !== MARKDOWN_BACKUP_FORMAT ||
    (value.version !== 2 && value.version !== 3 && value.version !== 4 && value.version !== MARKDOWN_BACKUP_VERSION)
  ) return null
  if (typeof value.appVersion !== 'string' || value.appVersion.length > 64) return null
  if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))) return null
  if (typeof value.snapshot !== 'string' || !STAMP_RE.test(value.snapshot)) return null
  if (!Array.isArray(value.notes) || !Array.isArray(value.attachments)) return null

  const notes: MarkdownBackupNoteEntry[] = []
  const noteIds = new Set<string>()
  const paths = new Set<string>()
  for (const raw of value.notes) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !NOTE_ID_RE.test(raw.id) || noteIds.has(raw.id)) return null
    if (!isSafeBackupPath(raw.path) || paths.has(raw.path.toLowerCase())) return null
    if (raw.state !== 'notes' && raw.state !== 'archived' && raw.state !== 'trash') return null
    if (typeof raw.archived !== 'boolean') return null
    if (raw.isEncrypted !== undefined && typeof raw.isEncrypted !== 'boolean') return null
    const isEncrypted = raw.isEncrypted === true
    if (
      !Array.isArray(raw.folder) ||
      raw.folder.length > LIMITS.folderDepthMax ||
      raw.folder.some((name) => !isBackupFolderName(name))
    ) return null
    if (
      !Array.isArray(raw.attachmentHashes) ||
      raw.attachmentHashes.some((hash) => typeof hash !== 'string' || !HASH_RE.test(hash)) ||
      new Set(raw.attachmentHashes).size !== raw.attachmentHashes.length
    ) return null
    if (raw.state === 'archived' && !raw.archived) return null
    if (raw.state === 'notes' && raw.archived) return null
    const notePrefix = value.version === 2
      ? `${backupSnapshotDir(value.snapshot)}/${raw.state}/`
      : `${raw.state}/`
    if (!raw.path.startsWith(notePrefix)) return null
    if (
      typeof raw.title !== 'string' ||
      raw.title.length > (isEncrypted ? ENCRYPTED_TITLE_MAX_LENGTH : LIMITS.titleMaxLength) ||
      (isEncrypted && !isNoteLockEnvelope(raw.title))
    ) return null
    if (
      !isSafeSize(raw.bytes) ||
      raw.bytes > LIMITS.importUploadMaxBytes ||
      typeof raw.sha256 !== 'string' ||
      !HASH_RE.test(raw.sha256)
    ) return null
    if (!isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) return null
    if (raw.deletedAt !== null && !isTimestamp(raw.deletedAt)) return null
    if (raw.state === 'trash' && raw.deletedAt === null) return null
    if (raw.state !== 'trash' && raw.deletedAt !== null) return null

    noteIds.add(raw.id)
    paths.add(raw.path.toLowerCase())
    notes.push({
      id: raw.id,
      path: raw.path,
      title: raw.title,
      folder: raw.folder as string[],
      attachmentHashes: raw.attachmentHashes as string[],
      state: raw.state,
      archived: raw.archived,
      bytes: raw.bytes,
      sha256: raw.sha256,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      deletedAt: raw.deletedAt,
      isEncrypted,
    })
  }

  const noteById = new Map(notes.map((note) => [note.id, note]))
  const attachments: MarkdownBackupAttachmentEntry[] = []
  const attachmentsByHash = new Map<string, MarkdownBackupAttachmentEntry>()
  const attachmentIds = new Set<string>()
  for (const raw of value.attachments) {
    if (!isRecord(raw)) return null
    if (typeof raw.sha256 !== 'string' || !HASH_RE.test(raw.sha256) || attachmentsByHash.has(raw.sha256)) return null
    if (!isSafeBackupPath(raw.path) || paths.has(raw.path.toLowerCase())) return null
    const attachmentPrefix = `attachments/${raw.sha256}--`
    if (!raw.path.startsWith(attachmentPrefix) || raw.path.length === attachmentPrefix.length) return null
    if (typeof raw.filename !== 'string' || !raw.filename || raw.filename.length > 180) return null
    if (typeof raw.mime !== 'string' || !raw.mime || raw.mime.length > 255) return null
    if (!isSafeSize(raw.size) || !isTimestamp(raw.createdAt)) return null

    const declaresEncryption = raw.encryption !== undefined
    const declaresIdentity = raw.id !== undefined || raw.noteId !== undefined || raw.plaintextSize !== undefined
    if (declaresEncryption !== declaresIdentity) return null
    if (declaresEncryption && raw.encryption !== 'note-lock-v1') return null
    const encrypted = raw.encryption === 'note-lock-v1'
    if (raw.size > LIMITS.attachmentMaxBytes + (encrypted ? LIMITS.noteAttachmentEnvelopeOverheadBytes : 0)) return null

    let id: string | undefined
    let noteId: string | undefined
    let plaintextSize: number | undefined
    if (encrypted) {
      if (typeof raw.id !== 'string' || !NOTE_ID_RE.test(raw.id) || attachmentIds.has(raw.id)) return null
      if (typeof raw.noteId !== 'string' || !NOTE_ID_RE.test(raw.noteId)) return null
      if (!isSafeSize(raw.plaintextSize) || raw.plaintextSize > LIMITS.attachmentMaxBytes) return null
      if (raw.size !== raw.plaintextSize + LIMITS.noteAttachmentEnvelopeOverheadBytes) return null
      const note = noteById.get(raw.noteId)
      if (!note?.isEncrypted || !note.attachmentHashes.includes(raw.sha256)) return null
      id = raw.id
      noteId = raw.noteId
      plaintextSize = raw.plaintextSize
      attachmentIds.add(id)
    }

    const attachment: MarkdownBackupAttachmentEntry = {
      path: raw.path,
      filename: raw.filename,
      mime: raw.mime,
      size: raw.size,
      sha256: raw.sha256,
      createdAt: raw.createdAt,
      ...(encrypted ? { id: id!, noteId: noteId!, encryption: 'note-lock-v1' as const, plaintextSize: plaintextSize! } : {}),
    }
    attachments.push(attachment)
    attachmentsByHash.set(attachment.sha256, attachment)
    paths.add(raw.path.toLowerCase())
  }
  for (const note of notes) {
    for (const hash of note.attachmentHashes) {
      const attachment = attachmentsByHash.get(hash)
      if (!attachment) return null
      const encrypted = attachment.encryption === 'note-lock-v1'
      if (note.isEncrypted !== encrypted) return null
      if (encrypted && attachment.noteId !== note.id) return null
    }
  }

  let templates: MarkdownBackupTemplatesEntry | undefined
  if (value.templates !== undefined) {
    if (!isRecord(value.templates)) return null
    const expectedPath = backupTemplatesPath(value.snapshot, value.version)
    if (
      value.templates.path !== expectedPath ||
      !isSafeSize(value.templates.bytes) ||
      value.templates.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.templates.sha256 !== 'string' ||
      !HASH_RE.test(value.templates.sha256)
    ) return null
    templates = { path: expectedPath, bytes: value.templates.bytes, sha256: value.templates.sha256 }
  }

  let automation: MarkdownBackupAutomationEntry | undefined
  if (value.automation !== undefined) {
    if (!isRecord(value.automation)) return null
    const expectedPath = backupAutomationPath(value.snapshot, value.version)
    if (
      value.automation.path !== expectedPath ||
      !isSafeSize(value.automation.bytes) ||
      value.automation.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.automation.sha256 !== 'string' ||
      !HASH_RE.test(value.automation.sha256)
    ) return null
    automation = { path: expectedPath, bytes: value.automation.bytes, sha256: value.automation.sha256 }
  }

  let subscriptions: MarkdownBackupSubscriptionsEntry | undefined
  if (value.subscriptions !== undefined) {
    if (!isRecord(value.subscriptions)) return null
    const expectedPath = backupSubscriptionsPath(value.snapshot, value.version)
    if (
      value.subscriptions.path !== expectedPath ||
      !isSafeSize(value.subscriptions.bytes) ||
      value.subscriptions.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.subscriptions.sha256 !== 'string' ||
      !HASH_RE.test(value.subscriptions.sha256)
    ) return null
    subscriptions = { path: expectedPath, bytes: value.subscriptions.bytes, sha256: value.subscriptions.sha256 }
  }

  let rss: MarkdownBackupRssEntry | undefined
  if (value.rss !== undefined) {
    if (!isRecord(value.rss)) return null
    const expectedPath = backupRssPath(value.snapshot, value.version)
    if (
      value.rss.path !== expectedPath ||
      !isSafeSize(value.rss.bytes) ||
      value.rss.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.rss.sha256 !== 'string' ||
      !HASH_RE.test(value.rss.sha256)
    ) return null
    rss = { path: expectedPath, bytes: value.rss.bytes, sha256: value.rss.sha256 }
  }

  let todos: MarkdownBackupTodosEntry | undefined
  if (value.todos !== undefined) {
    if (!isRecord(value.todos)) return null
    const expectedPath = backupTodosPath(value.snapshot, value.version)
    if (
      value.todos.path !== expectedPath ||
      !isSafeSize(value.todos.bytes) ||
      value.todos.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.todos.sha256 !== 'string' ||
      !HASH_RE.test(value.todos.sha256)
    ) return null
    todos = { path: expectedPath, bytes: value.todos.bytes, sha256: value.todos.sha256 }
  }

  let music: MarkdownBackupMusicEntry | undefined
  if (value.music !== undefined) {
    if (!isRecord(value.music)) return null
    const expectedPath = backupMusicPath(value.snapshot, value.version)
    if (
      value.music.path !== expectedPath ||
      !isSafeSize(value.music.bytes) ||
      value.music.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.music.sha256 !== 'string' ||
      !HASH_RE.test(value.music.sha256)
    ) return null
    music = { path: expectedPath, bytes: value.music.bytes, sha256: value.music.sha256 }
  }

  let reader: MarkdownBackupReaderEntry | undefined
  if (value.reader !== undefined) {
    if (!isRecord(value.reader)) return null
    const expectedPath = backupReaderPath(value.snapshot, value.version)
    if (
      value.reader.path !== expectedPath ||
      !isSafeSize(value.reader.bytes) ||
      value.reader.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.reader.sha256 !== 'string' ||
      !HASH_RE.test(value.reader.sha256)
    ) return null
    reader = { path: expectedPath, bytes: value.reader.bytes, sha256: value.reader.sha256 }
  }
  let calendar: MarkdownBackupCalendarEntry | undefined
  if (value.calendar !== undefined) {
    if (!isRecord(value.calendar)) return null
    const expectedPath = backupCalendarPath(value.snapshot, value.version)
    if (
      value.calendar.path !== expectedPath ||
      !isSafeSize(value.calendar.bytes) ||
      value.calendar.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.calendar.sha256 !== 'string' ||
      !HASH_RE.test(value.calendar.sha256)
    ) return null
    calendar = { path: expectedPath, bytes: value.calendar.bytes, sha256: value.calendar.sha256 }
  }

  let youtube: MarkdownBackupYouTubeEntry | undefined
  if (value.youtube !== undefined) {
    if (value.version !== MARKDOWN_BACKUP_VERSION || !isRecord(value.youtube)) return null
    const expectedPath = backupYouTubePath(value.snapshot, value.version)
    if (
      value.youtube.path !== expectedPath ||
      !isSafeSize(value.youtube.bytes) ||
      value.youtube.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.youtube.sha256 !== 'string' ||
      !HASH_RE.test(value.youtube.sha256)
    ) return null
    youtube = { path: expectedPath, bytes: value.youtube.bytes, sha256: value.youtube.sha256 }
  }

  let scriptshub: MarkdownBackupScriptsHubEntry | undefined
  if (value.scriptshub !== undefined) {
    if (!isRecord(value.scriptshub)) return null
    const expectedPath = backupScriptsHubPath(value.snapshot, value.version)
    if (
      value.scriptshub.path !== expectedPath ||
      !isSafeSize(value.scriptshub.bytes) ||
      value.scriptshub.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.scriptshub.sha256 !== 'string' ||
      !HASH_RE.test(value.scriptshub.sha256)
    ) return null
    scriptshub = { path: expectedPath, bytes: value.scriptshub.bytes, sha256: value.scriptshub.sha256 }
  }

  let email: MarkdownBackupEmailEntry | undefined
  if (value.email !== undefined) {
    if (!isRecord(value.email)) return null
    const expectedPath = backupEmailPath(value.snapshot)
    if (
      value.email.path !== expectedPath ||
      !isSafeSize(value.email.bytes) ||
      value.email.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.email.sha256 !== 'string' ||
      !HASH_RE.test(value.email.sha256) ||
      typeof value.email.includesAttachments !== 'boolean'
    ) return null
    email = {
      path: expectedPath,
      bytes: value.email.bytes,
      sha256: value.email.sha256,
      includesAttachments: value.email.includesAttachments,
    }
  }

  let inknote: MarkdownBackupInknoteEntry | undefined
  if (value.inknote !== undefined) {
    if (!isRecord(value.inknote)) return null
    const expectedPath = backupInknotePath(value.snapshot, value.version)
    if (
      value.inknote.path !== expectedPath ||
      !isSafeSize(value.inknote.bytes) ||
      value.inknote.bytes > LIMITS.importUploadMaxBytes ||
      typeof value.inknote.sha256 !== 'string' ||
      !HASH_RE.test(value.inknote.sha256)
    ) return null
    inknote = { path: expectedPath, bytes: value.inknote.bytes, sha256: value.inknote.sha256 }
  }

  return {
    format: MARKDOWN_BACKUP_FORMAT,
    version: value.version,
    appVersion: value.appVersion,
    createdAt: value.createdAt,
    snapshot: value.snapshot,
    notes,
    attachments,
    templates,
    automation,
    subscriptions,
    rss,
    todos,
    music,
    reader,
    calendar,
    youtube,
    scriptshub,
    email,
    inknote,
  }
}

export function isSafeBackupPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 2048 || value.includes('\\')) return false
  if (value.startsWith('/') || value.endsWith('/')) return false
  const parts = value.split('/')
  return parts.every(
    (part) => part && part !== '.' && part !== '..' && !/[\u0000-\u001f]/.test(part),
  )
}

function isSafeSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isBackupFolderName(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= LIMITS.folderNameMaxLength &&
    value.trim() === value &&
    !/[\u0000-\u001f/\\]/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
