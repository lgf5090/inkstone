/** Backup archive batch import, attachments, markdown entries and validation helpers. */
import { isSafeBackupPath, parseMarkdownBackupManifest, type MarkdownBackupAttachmentEntry, type MarkdownBackupManifest, type MarkdownBackupNoteEntry } from '@shared/backup-format'
import { LIMITS } from '@shared/constants'
import { parseNoteLockNote } from '@shared/crypto'
import { formatBytes } from '@shared/byte-format'
import { persistAttachmentWithinQuota, rollbackPersistedAttachments } from '../attachments/storage'
import { selectAttachmentStorage } from '../attachments/backend'
import type { AppBindings } from '../env'
import { type ExistingAttachmentRow } from '../transfer/store'
import { applyBackupTemplates } from '../backup/templates'
import { applyBackupQuickAdd } from '../backup/quickadd'
import { applyBackupSubscriptions } from '../subscriptions/backup'
import { parseRssBackup } from '@shared/rss/backup'
import { restoreServerRssArticles, storeRssLibrary } from '../lib/rss-store'
import { applyBackupTodos } from '../todos/backup'
import type { Context } from 'hono'
import { applyBackupMusic } from '../music/backup'
import { applyBackupReader } from '../reader/backup'
import { applyBackupInknote } from '../inknote/backup'
import { applyBackupCalendar } from '../calendar/backup'
import { applyBackupYouTube } from '../youtube/backup'
import { applyBackupScriptsHub } from '../scriptshub/backup'
import { backupEmailAttachmentPath, backupEmailRawMimePath, parseEmailBackupBundle, type EmailBackupAttachment, type EmailBackupBundle, type EmailBackupRawMime } from '@shared/email/backup'
import { EMAIL_INBOUND_MAX_BYTES } from '@shared/email/model'
import { applyBackupEmail } from '../email/backup'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { assertContentSize } from '../lib/request'
import { existingAttachmentMatches, loadExistingNoteIndex, prefetchExistingNoteIndexes } from './transfer-import-support'
import { ensureFolderPath, insertNote, updateImportedNote } from './transfer-import-notes'
import { addWarning, validTimestamp } from './transfer-import-support'
import type { ImportContext, PlannedBackupFile, PreparedAttachmentCandidate, SelectedImportFile } from './transfer-import-support'
import type { InsertInput } from './transfer-import-notes'

export function parsePostedBackupManifest(value: string | File | null): MarkdownBackupManifest | null {
  if (value === null) return null
  if (typeof value !== 'string' || value.length > LIMITS.importBundleMaxBytes) {
    throw ApiError.badRequest('The backup manifest is too large')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw ApiError.badRequest('The backup manifest is not valid JSON')
  }
  const manifest = parseMarkdownBackupManifest(parsed)
  if (!manifest) throw ApiError.badRequest('This is not a valid Inkstone Markdown backup manifest')
  return manifest
}

export function parsePostedBackupPaths(value: string | File | null, count: number): string[] | null {
  if (value === null) return null
  if (typeof value !== 'string' || value.length > 1024 * 1024) throw ApiError.badRequest('The backup file list is too large')
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw ApiError.badRequest('The backup file list is not valid JSON')
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== count ||
    parsed.some((path) => !isSafeBackupPath(path))
  ) {
    throw ApiError.badRequest('The backup file list is invalid')
  }
  return parsed as string[]
}

export async function importBackupFileBatch(
  c: Context<AppBindings>,
  userId: string,
  selected: readonly SelectedImportFile[],
  manifest: MarkdownBackupManifest,
  ctx: ImportContext,
): Promise<void> {
  const noteByPath = new Map(manifest.notes.map((entry) => [entry.path.toLowerCase(), entry]))
  const attachmentByPath = new Map(
    manifest.attachments.map((entry) => [entry.path.toLowerCase(), entry]),
  )
  const templatesByPath = manifest.templates?.path.toLowerCase() ?? null
  const automationByPath = manifest.automation?.path.toLowerCase() ?? null
  const subscriptionsByPath = manifest.subscriptions?.path.toLowerCase() ?? null
  const rssByPath = manifest.rss?.path.toLowerCase() ?? null
  const todosByPath = manifest.todos?.path.toLowerCase() ?? null
  const musicByPath = manifest.music?.path.toLowerCase() ?? null
  const readerByPath = manifest.reader?.path.toLowerCase() ?? null
  const calendarByPath = manifest.calendar?.path.toLowerCase() ?? null
  const youtubeByPath = manifest.youtube?.path.toLowerCase() ?? null
  const scriptsHubByPath = manifest.scriptshub?.path.toLowerCase() ?? null
  const inknoteByPath = manifest.inknote?.path.toLowerCase() ?? null
  const emailByPath = manifest.email?.path.toLowerCase() ?? null
  const emailItem = emailByPath === null
    ? undefined
    : selected.find((item) => item.path.toLowerCase() === emailByPath)
  const emailBytes = emailItem
    ? new Uint8Array(await emailItem.file.arrayBuffer())
    : null
  const emailBundle = emailBytes ? parseEmailBundleBytes(emailBytes) : null
  if (emailBundle && manifest.email) {
    if (emailBundle.snapshot !== manifest.snapshot) {
      throw new Error('The email backup snapshot does not match the manifest')
    }
    if (emailBundle.includesAttachments !== manifest.email.includesAttachments) {
      throw new Error('The email backup attachment setting does not match the manifest')
    }
  }
  const emailAttachmentByPath = new Map<string, EmailBackupAttachment>()
  const emailRawMimeByPath = new Map<string, EmailBackupRawMime>()
  if (emailBundle?.includesAttachments) {
    for (const account of emailBundle.accounts) {
      for (const message of account.messages) {
        if (message.rawMime && !message.rawMime.missing) {
          const rawPath = backupEmailRawMimePath(emailBundle.snapshot, account.id, message.id).toLowerCase()
          if (emailRawMimeByPath.has(rawPath)) throw new Error(`The email backup contains a duplicate raw MIME path: ${rawPath}`)
          emailRawMimeByPath.set(rawPath, message.rawMime)
        }
        for (const attachment of message.attachments) {
          if (attachment.missing) continue
          const attachmentPath = backupEmailAttachmentPath(
            emailBundle.snapshot,
            account.id,
            message.id,
            attachment.id,
            attachment.filename,
          )
          if (emailAttachmentByPath.has(attachmentPath.toLowerCase())) {
            throw new Error(`The email backup contains a duplicate attachment path: ${attachmentPath}`)
          }
          emailAttachmentByPath.set(attachmentPath.toLowerCase(), attachment)
        }
      }
    }
  }
  const seen = new Set<string>()
  const planned = selected.map(({ file, path }) => {
    if (!isSafeBackupPath(path)) throw new Error(`Invalid backup path: ${path}`)
    const key = path.toLowerCase()
    if (seen.has(key)) throw new Error(`The selected backup contains a duplicate path: ${path}`)
    seen.add(key)
    const note = noteByPath.get(key)
    const attachment = attachmentByPath.get(key)
    const templates = templatesByPath !== null && key === templatesByPath
    const automation = automationByPath !== null && key === automationByPath
    const subscriptions = subscriptionsByPath !== null && key === subscriptionsByPath
    const rss = rssByPath !== null && key === rssByPath
    const todos = todosByPath !== null && key === todosByPath
    const music = musicByPath !== null && key === musicByPath
    const reader = readerByPath !== null && key === readerByPath
    const calendar = calendarByPath !== null && key === calendarByPath
    const youtube = youtubeByPath !== null && key === youtubeByPath
    const scriptsHub = scriptsHubByPath !== null && key === scriptsHubByPath
    const inknote = inknoteByPath !== null && key === inknoteByPath
    const email = emailByPath !== null && key === emailByPath
    const emailAttachment = emailAttachmentByPath.get(key) ?? null
    const emailRawMime = emailRawMimeByPath.get(key) ?? null
    if (!note && !attachment && !templates && !automation && !subscriptions && !rss && !todos && !music && !reader && !calendar && !youtube && !scriptsHub && !email && !emailAttachment && !emailRawMime && !inknote) {
      throw new Error(`The file is not listed in the backup manifest: ${path}`)
    }
    return { file, path, note, attachment, templates, automation, subscriptions, rss, todos, music, reader, calendar, youtube, scriptsHub, email, emailAttachment, emailRawMime, inknote }
  })

  const cachedBytes = new Map<string, Uint8Array>()
  const noteTextByPath = new Map<string, string>()
  let scriptsHubText: string | null = null
  for (const item of planned) {
    if (item.email) {
      await verifyBackupEntry(
        emailBytes!,
        manifest.email!.bytes,
        manifest.email!.sha256,
        manifest.email!.path,
      )
      decodeBackupText(emailBytes!, manifest.email!.path)
      cachedBytes.set(item.path.toLowerCase(), emailBytes!)
      continue
    }
    if (item.emailAttachment) {
      const bytes = new Uint8Array(await item.file.arrayBuffer())
      if (bytes.byteLength !== item.emailAttachment.size) {
        throw new Error(`Backup file length verification failed: ${item.path}`)
      }
      if (bytes.byteLength > LIMITS.attachmentMaxBytes) {
        throw new Error(`${item.emailAttachment.filename}: the attachment exceeds ${formatBytes(LIMITS.attachmentMaxBytes)}`)
      }
      if (item.emailAttachment.sha256 && (await sha256Hex(bytes)) !== item.emailAttachment.sha256) {
        throw new Error(`Backup file SHA-256 verification failed: ${item.path}`)
      }
      cachedBytes.set(item.path.toLowerCase(), bytes)
      continue
    }
    if (item.emailRawMime) {
      const bytes = new Uint8Array(await item.file.arrayBuffer())
      if (bytes.byteLength !== item.emailRawMime.size) {
        throw new Error(`Backup file length verification failed: ${item.path}`)
      }
      if (bytes.byteLength > EMAIL_INBOUND_MAX_BYTES) {
        throw new Error(`The raw MIME exceeds ${formatBytes(EMAIL_INBOUND_MAX_BYTES)}`)
      }
      if (await sha256Hex(bytes) !== item.emailRawMime.sha256) {
        throw new Error(`Backup file SHA-256 verification failed: ${item.path}`)
      }
      cachedBytes.set(item.path.toLowerCase(), bytes)
      continue
    }
    const entry = item.note
      ?? item.attachment
      ?? (item.templates ? manifest.templates ?? null : null)
      ?? (item.automation ? manifest.automation ?? null : null)
      ?? (item.subscriptions ? manifest.subscriptions ?? null : null)
      ?? (item.rss ? manifest.rss ?? null : null)
      ?? (item.todos ? manifest.todos ?? null : null)
      ?? (item.music ? manifest.music ?? null : null)
      ?? (item.reader ? manifest.reader ?? null : null)
      ?? (item.calendar ? manifest.calendar ?? null : null)
      ?? (item.youtube ? manifest.youtube ?? null : null)
      ?? (item.scriptsHub ? manifest.scriptshub ?? null : null)
      ?? (item.inknote ? manifest.inknote ?? null : null)
    if (!entry) continue
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    await verifyBackupEntry(
      bytes,
      item.note ? item.note.bytes
        : item.attachment ? item.attachment.size
        : item.templates ? manifest.templates!.bytes
        : item.automation ? manifest.automation!.bytes
        : item.music ? manifest.music!.bytes
        : item.reader ? manifest.reader!.bytes
        : item.todos ? manifest.todos!.bytes
        : item.calendar ? manifest.calendar!.bytes
        : item.youtube ? manifest.youtube!.bytes
        : item.scriptsHub ? manifest.scriptshub!.bytes
        : item.inknote ? manifest.inknote!.bytes
        : item.rss ? manifest.rss!.bytes
        : manifest.subscriptions!.bytes,
      entry.sha256,
      entry.path,
    )
    if (item.attachment?.encryption === 'note-lock-v1' && ![73, 75, 65, 49].every((byte, index) => bytes[index] === byte)) {
      throw new Error(`The encrypted attachment envelope is invalid: ${entry.path}`)
    }
    if (item.note) {
      const text = decodeBackupText(bytes, entry.path)
      if (item.note.isEncrypted) {
        try {
          parseNoteLockNote({ title: item.note.title, content: text })
        } catch {
          throw new Error(`The locked note does not contain matching valid envelopes: ${entry.path}`)
        }
      }
      noteTextByPath.set(item.path.toLowerCase(), text)
    } else if (item.templates || item.automation || item.subscriptions || item.rss || item.todos || item.music || item.reader || item.calendar || item.youtube || item.scriptsHub || item.inknote) {
      const text = decodeBackupText(bytes, entry.path)
      if (item.scriptsHub) scriptsHubText = text
    }
  }

  const plannedNoteIds = planned
    .map((item) => item.note?.id)
    .filter(Boolean) as string[]
  await prefetchExistingNoteIndexes(plannedNoteIds, ctx)
  await assertLockedBackupCanRestore(planned, noteTextByPath, ctx)
  if (scriptsHubText !== null) {
    const summary = await applyBackupScriptsHub(c.env, userId, scriptsHubText)
    if (summary.missingAssets.length) {
      addWarning(ctx.result, `${summary.missingAssets.length} ScriptsHub assets were not present in the backup`)
    }
  }

  for (const item of planned.filter((entry) => entry.attachment && entry.attachment.encryption !== 'note-lock-v1')) {
    const entry = item.attachment!
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    await importBackupAttachment(c.env, userId, entry, bytes, ctx)
  }
  for (const item of planned.filter((entry) => entry.note)) {
    const entry = item.note!
    const text = noteTextByPath.get(item.path.toLowerCase())!
    await importBackupMarkdown(c, userId, entry, text, ctx)
  }
  await assertEncryptedAttachmentNotesMatch(manifest, planned, noteTextByPath, ctx)
  for (const item of planned.filter((entry) => entry.attachment?.encryption === 'note-lock-v1')) {
    const entry = item.attachment!
    const bytes = new Uint8Array(await item.file.arrayBuffer())
    await importEncryptedBackupAttachment(c.env, userId, entry, bytes, ctx)
  }
  const templatesItem = planned.find((item) => item.templates)
  if (templatesItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await templatesItem.file.arrayBuffer()),
    )
    await applyBackupTemplates(c.env.DB, userId, text)
  }
  const automationItem = planned.find((item) => item.automation)
  if (automationItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await automationItem.file.arrayBuffer()),
    )
    await applyBackupQuickAdd(c.env.DB, userId, text)
  }
  const subscriptionsItem = planned.find((item) => item.subscriptions)
  if (subscriptionsItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await subscriptionsItem.file.arrayBuffer()),
    )
    const summary = await applyBackupSubscriptions(c.env.DB, userId, text)
    ctx.result.subscriptionItems = (ctx.result.subscriptionItems ?? 0) + summary.items
    ctx.result.subscriptionPayments = (ctx.result.subscriptionPayments ?? 0) + summary.payments
    ctx.result.subscriptionRules = (ctx.result.subscriptionRules ?? 0) + summary.rules
    ctx.result.subscriptionLabels = (ctx.result.subscriptionLabels ?? 0) + summary.labels
  }
  const rssItem = planned.find((item) => item.rss)
  if (rssItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await rssItem.file.arrayBuffer()),
    )
    const backup = parseRssBackup(text)
    if (!backup) throw new Error('The RSS backup is invalid or exceeds its limits')
    await storeRssLibrary(c.env.DB, userId, backup.library, Date.now())
    await restoreServerRssArticles(c.env.DB, userId, backup.articles)
  }
  const todosItem = planned.find((item) => item.todos)
  if (todosItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await todosItem.file.arrayBuffer()),
    )
    await applyBackupTodos(c.env.DB, userId, text)
  }
  const musicItem = planned.find((item) => item.music)
  if (musicItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await musicItem.file.arrayBuffer()),
    )
    const summary = await applyBackupMusic(c.env.DB, userId, text, {
      role: c.get('user')?.role,
      env: c.env,
      restoreSettings: ctx.restoreMusicSettings !== false,
    })
    ctx.result.musicTracks = (ctx.result.musicTracks ?? 0) + summary.tracks
    ctx.result.musicPlaylists = (ctx.result.musicPlaylists ?? 0) + summary.playlists
    ctx.result.musicFavorites = (ctx.result.musicFavorites ?? 0) + summary.favorites
    ctx.result.musicHistory = (ctx.result.musicHistory ?? 0) + summary.history
    ctx.result.musicObjects = (ctx.result.musicObjects ?? 0) + summary.objects
    if (summary.missingObjects) {
      addWarning(ctx.result, `${summary.missingObjects} music objects were not present in the R2 bucket; missing track and cover keys were cleared and absent ledger entries skipped`)
    }
    if (summary.mounts > 0) {
      addWarning(ctx.result, `${summary.mounts} music mounts were restored without credentials; re-enter mount passwords or tokens before using them`)
    }
  }
  const readerItem = planned.find((item) => item.reader)
  if (readerItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await readerItem.file.arrayBuffer()),
    )
    const summary = await applyBackupReader(c.env, userId, text)
    if (summary.missingObjects) addWarning(ctx.result, `${summary.missingObjects} reader objects were not present in the R2 bucket backup`)
  }
  const calendarItem = planned.find((item) => item.calendar)
  if (calendarItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await calendarItem.file.arrayBuffer()),
    )
    const summary = await applyBackupCalendar(c.env.DB, userId, text)
    ctx.result.calendarEvents = (ctx.result.calendarEvents ?? 0) + summary.events
  }
  const youtubeItem = planned.find((item) => item.youtube)
  if (youtubeItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await youtubeItem.file.arrayBuffer()),
    )
    let youtube: unknown
    try {
      youtube = JSON.parse(text)
    } catch {
      throw new Error('The YouTube backup is not valid JSON')
    }
    const summary = await applyBackupYouTube(c.env.DB, userId, youtube)
    if (!summary.complete) addWarning(ctx.result, 'Only part of the YouTube library was restored')
  }
  const inknoteItem = planned.find((item) => item.inknote)
  if (inknoteItem) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      new Uint8Array(await inknoteItem.file.arrayBuffer()),
    )
    const summary = await applyBackupInknote(c.env, userId, text)
    if (summary.missingAssets.length) {
      addWarning(ctx.result, `${summary.missingAssets.length} Inknote assets were not present in the backup`)
    }
  }
  if (emailBundle && emailBytes) {
    const attachments = new Map<string, Uint8Array>()
    for (const item of planned) {
      if (!item.emailAttachment && !item.emailRawMime) continue
      const bytes = cachedBytes.get(item.path.toLowerCase())
      if (bytes) attachments.set(item.path.toLowerCase(), bytes)
    }
    const summary = await applyBackupEmail(c.env, userId, { bundle: emailBundle, attachments })
    ctx.result.emailAccounts = (ctx.result.emailAccounts ?? 0) + summary.accounts
    ctx.result.emailMessages = (ctx.result.emailMessages ?? 0) + summary.messages
    ctx.result.emailCreatedMessages = (ctx.result.emailCreatedMessages ?? 0) + summary.createdMessages
    ctx.result.emailSkippedMessages = (ctx.result.emailSkippedMessages ?? 0) + summary.skippedMessages
    ctx.result.emailAttachments = (ctx.result.emailAttachments ?? 0) + summary.attachments
    ctx.result.emailMissingAttachments = (ctx.result.emailMissingAttachments ?? 0) + summary.missingAttachments
    for (const warning of summary.warnings) addWarning(ctx.result, warning)
    if (summary.missingAttachments > 0) {
      addWarning(ctx.result, `${summary.missingAttachments} email attachment files were not present in the backup`)
    }
  }
}

export function parseEmailBundleBytes(bytes: Uint8Array): EmailBackupBundle {
  const text = decodeBackupText(bytes, 'email backup')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('The email backup is not valid JSON')
  }
  const bundle = parseEmailBackupBundle(parsed)
  if (!bundle) throw new Error('The email backup is not valid')
  return bundle
}

export function decodeBackupText(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new Error(`The backup file is not valid UTF-8: ${path}`)
  }
}

/** Validate every id and conflict that cannot be solved by remapping before writing any rows. */
export async function assertLockedBackupCanRestore(
  planned: readonly PlannedBackupFile[],
  noteTextByPath: ReadonlyMap<string, string>,
  ctx: ImportContext,
): Promise<void> {
  const lockedNotes = planned.flatMap((item) => item.note?.isEncrypted ? [item.note] : [])
  const encryptedAttachments = planned.flatMap((item) =>
    item.attachment?.encryption === 'note-lock-v1' ? [item.attachment] : [])
  if (!lockedNotes.length && !encryptedAttachments.length) return

  const requiredNoteIds = [...new Set([
    ...lockedNotes.map((note) => note.id),
    ...encryptedAttachments.map((attachment) => attachment.noteId!),
  ])]
  await prefetchExistingNoteIndexes(requiredNoteIds, ctx)
  const [noteOwners, noteRows, attachmentRows, attachmentOwners] = await Promise.all([
    ctx.store.noteOwnersByIds(requiredNoteIds),
    ctx.store.notesForImportByIds(requiredNoteIds),
    ctx.store.attachmentsByIds(encryptedAttachments.map((attachment) => attachment.id!)),
    ctx.store.attachmentOwnersByIds(encryptedAttachments.map((attachment) => attachment.id!)),
  ])
  const selectedNoteIds = new Set(lockedNotes.map((note) => note.id))
  for (const noteId of requiredNoteIds) {
    const owner = noteOwners.get(noteId)
    if (owner && owner !== ctx.store.userId) {
      throw new Error(`A locked note id belongs to another account: ${noteId}`)
    }
    const existing = await loadExistingNoteIndex(noteId, ctx)
    if (existing && existing.id !== noteId) {
      throw new Error(`A locked note cannot be restored under a remapped id: ${noteId}`)
    }
    const current = noteRows.get(noteId)
    if (!selectedNoteIds.has(noteId) && (!current || current.is_encrypted !== 1)) {
      throw new Error(`Restore the locked note before its encrypted attachment: ${noteId}`)
    }
  }

  for (const note of lockedNotes) {
    const current = noteRows.get(note.id)
    if (!current) continue
    if (current.is_encrypted !== 1) throw new Error(`The note encryption state conflicts with the backup: ${note.id}`)
    if (ctx.conflict === 'duplicate') throw new Error(`A locked note cannot be duplicated during restore: ${note.id}`)
    const text = noteTextByPath.get(note.path.toLowerCase())!
    const matches = current.title === note.title && current.content === text
    if (!matches && (ctx.conflict === 'skip' || current.updated_at >= importedNoteUpdatedAt(note))) {
      throw new Error(`The current locked note does not match the backup: ${note.id}`)
    }
  }

  const pendingCleanupIds = new Set(await ctx.store.pendingCleanupObjectKeys(
    encryptedAttachments.map((attachment) => attachment.id!),
  ))
  for (const attachment of encryptedAttachments) {
    const owner = attachmentOwners.get(attachment.id!)
    if (owner && owner !== ctx.store.userId) {
      throw new Error(`An encrypted attachment id belongs to another account: ${attachment.id}`)
    }
    const existing = attachmentRows.get(attachment.id!)
    if (existing) {
      if (existing.user_id !== ctx.store.userId || existing.id !== attachment.id || !encryptedAttachmentMetadataMatches(existing, attachment)) {
        throw new Error(`An encrypted attachment id has conflicting metadata: ${attachment.id}`)
      }
    } else if (pendingCleanupIds.has(attachment.id!)) {
      throw new Error(`An encrypted attachment id is still awaiting cleanup: ${attachment.id}`)
    }
  }
}

/** A skipped or concurrently changed note must never receive bytes sealed for another body. */
export async function assertEncryptedAttachmentNotesMatch(
  manifest: MarkdownBackupManifest,
  planned: readonly PlannedBackupFile[],
  noteTextByPath: ReadonlyMap<string, string>,
  ctx: ImportContext,
): Promise<void> {
  const encryptedAttachments = planned.flatMap((item) =>
    item.attachment?.encryption === 'note-lock-v1' ? [item.attachment] : [])
  if (!encryptedAttachments.length) return
  const noteById = new Map(manifest.notes.map((note) => [note.id, note]))
  const noteIds = [...new Set(encryptedAttachments.map((attachment) => attachment.noteId!))]
  const noteRows = await ctx.store.notesForImportByIds(noteIds)
  for (const attachment of encryptedAttachments) {
    const note = noteById.get(attachment.noteId!)
    const current = noteRows.get(attachment.noteId!)
    if (!note || !current || current.is_encrypted !== 1) {
      throw new Error(`The locked note is unavailable for encrypted attachment: ${attachment.id}`)
    }
    const expectedText = noteTextByPath.get(note.path.toLowerCase())
    if (expectedText !== undefined && (current.title !== note.title || current.content !== expectedText)) {
      throw new Error(`The locked note no longer matches its encrypted attachment: ${attachment.id}`)
    }
  }
}

export function importedNoteUpdatedAt(entry: MarkdownBackupNoteEntry): number {
  const importedUpdatedAt = validTimestamp(entry.updatedAt)
  const importedCreatedAt = validTimestamp(entry.createdAt)
  const deletedAt = entry.state === 'trash'
    ? validTimestamp(entry.deletedAt) || importedUpdatedAt || Date.now()
    : 0
  return Math.max(importedUpdatedAt || importedCreatedAt, deletedAt)
}

export function encryptedAttachmentMetadataMatches(
  row: ExistingAttachmentRow,
  entry: MarkdownBackupAttachmentEntry,
): boolean {
  return row.note_id === entry.noteId &&
    row.encryption === 'note-lock-v1' &&
    row.plaintext_size === entry.plaintextSize &&
    row.filename === entry.filename &&
    row.mime === entry.mime &&
    row.size === entry.size &&
    row.sha256 === entry.sha256
}

export async function verifyBackupEntry(
  bytes: Uint8Array,
  expectedBytes: number,
  expectedHash: string,
  path: string,
): Promise<void> {
  if (bytes.byteLength !== expectedBytes) throw new Error(`Backup file length verification failed: ${path}`)
  if ((await sha256Hex(bytes)) !== expectedHash) throw new Error(`Backup file SHA-256 verification failed: ${path}`)
}

export async function importBackupAttachment(
  env: AppBindings['Bindings'],
  userId: string,
  entry: MarkdownBackupAttachmentEntry,
  bytes: Uint8Array,
  ctx: ImportContext,
): Promise<void> {
  if (entry.size > LIMITS.attachmentMaxBytes) {
    throw new Error(`${entry.filename}: the attachment exceeds ${formatBytes(LIMITS.attachmentMaxBytes)}`)
  }
  if (!selectAttachmentStorage(env)) {
    throw new Error('This instance has no R2 or Workers KV attachment binding and cannot restore attachments')
  }

  const candidate: PreparedAttachmentCandidate = {
    sourceId: entry.sha256,
    sourceNoteId: null,
    filename: entry.filename,
    reportedMime: entry.mime,
    bytes,
    sha256: entry.sha256,
    createdAt: validTimestamp(entry.createdAt) || Date.now(),
  }
  const restored = await ctx.store.restoredAttachment(entry.sha256)
  if (restored.mapped?.user_id === userId
    && await existingAttachmentMatches(env, restored.mapped, candidate)) {
    ctx.result.skippedAttachments++
    return
  }

  const sameContent = restored.byHash
  if (sameContent && await existingAttachmentMatches(env, sameContent, candidate)) {
    await ctx.store.upsertImportMappings('attachment', [
      { sourceId: entry.sha256, targetId: sameContent.id },
    ])
    ctx.result.skippedAttachments++
    return
  }

  const persisted = await persistAttachmentWithinQuota(env, {
    id: newId(),
    userId,
    scope: 'notes',
    noteId: null,
    filename: entry.filename,
    reportedMime: entry.mime,
    bytes,
    createdAt: candidate.createdAt,
  })
  try {
    await ctx.store.upsertImportMappings('attachment', [
      { sourceId: entry.sha256, targetId: persisted.id },
    ])
  } catch (error) {
    await rollbackPersistedAttachments(env, [persisted]).catch(() => {})
    throw error
  }
  ctx.result.createdAttachments++
}

/** Encrypted bytes keep both AAD ids, so they are never hash-deduplicated or re-parented. */
export async function importEncryptedBackupAttachment(
  env: AppBindings['Bindings'],
  userId: string,
  entry: MarkdownBackupAttachmentEntry,
  bytes: Uint8Array,
  ctx: ImportContext,
): Promise<void> {
  if (!selectAttachmentStorage(env)) {
    throw new Error('This instance has no R2 or Workers KV attachment binding and cannot restore attachments')
  }
  const id = entry.id!
  const noteId = entry.noteId!
  const existing = (await ctx.store.attachmentsByIds([id])).get(id)
  if (existing) {
    if (
      existing.user_id !== userId ||
      existing.id !== id ||
      !encryptedAttachmentMetadataMatches(existing, entry) ||
      !await existingAttachmentMatches(env, existing, {
        sourceId: id,
        sourceNoteId: noteId,
        filename: entry.filename,
        reportedMime: entry.mime,
        bytes,
        sha256: entry.sha256,
        createdAt: validTimestamp(entry.createdAt) || Date.now(),
      })
    ) {
      throw new Error(`The encrypted attachment id has conflicting content: ${id}`)
    }
    ctx.result.skippedAttachments++
    return
  }

  const persisted = await persistAttachmentWithinQuota(env, {
    id,
    userId,
    scope: 'notes',
    noteId,
    filename: entry.filename,
    reportedMime: entry.mime,
    bytes,
    createdAt: validTimestamp(entry.createdAt) || Date.now(),
    encryption: 'note-lock-v1',
    plaintextSize: entry.plaintextSize,
  })
  try {
    await ctx.store.upsertImportMappings('attachment', [{ sourceId: id, targetId: persisted.id }])
  } catch (error) {
    await rollbackPersistedAttachments(env, [persisted]).catch(() => {})
    throw error
  }
  ctx.result.createdAttachments++
}

export const BACKUP_ATTACHMENT_URL_RE =
  /(?:\.\.\/)+attachments\/([0-9a-f]{64})--[^\s<>"')\]?#]+/g

export async function importBackupMarkdown(
  c: { env: AppBindings['Bindings'] },
  userId: string,
  entry: MarkdownBackupNoteEntry,
  backupContent: string,
  ctx: ImportContext,
): Promise<void> {
  const isEncrypted = entry.isEncrypted === true
  let content: string
  if (isEncrypted) {
    try {
      parseNoteLockNote({ title: entry.title, content: backupContent })
    } catch {
      throw new Error(`The locked note does not contain matching valid envelopes: ${entry.path}`)
    }
    content = backupContent
  } else {
    const hashes = entry.attachmentHashes
    const expectedHashes = new Set(hashes)
    const attachmentIds = await ctx.store.attachmentTargetsByHash(hashes)
    for (const hash of hashes) {
      if (!attachmentIds.has(hash)) throw new Error(`Restore the referenced attachment before this note: ${entry.path}`)
    }
    content = backupContent.replace(
      BACKUP_ATTACHMENT_URL_RE,
      (match, hash: string) => expectedHashes.has(hash)
        ? `/api/files/${attachmentIds.get(hash)}`
        : match,
    )
  }
  assertContentSize(content)

  const folderId = entry.folder.length
    ? await ensureFolderPath(entry.folder.join('/'), ctx)
    : null
  const sourceId = entry.id
  const importedUpdatedAt = validTimestamp(entry.updatedAt)
  const importedCreatedAt = validTimestamp(entry.createdAt)
  const deletedAt = entry.state === 'trash'
    ? validTimestamp(entry.deletedAt) || importedUpdatedAt || Date.now()
    : undefined
  const effectiveUpdatedAt = Math.max(importedUpdatedAt || importedCreatedAt, deletedAt ?? 0)
  const input: InsertInput = {
    id: sourceId,
    content,
    title: entry.title,
    folderId,
    isArchived: entry.archived,
    createdAt: importedCreatedAt,
    updatedAt: effectiveUpdatedAt,
    deletedAt,
    isEncrypted,
  }
  const existing = await loadExistingNoteIndex(sourceId, ctx)
  if (existing) {
    if (ctx.conflict === 'skip') {
      ctx.result.skippedNotes++
      return
    }
    if (ctx.conflict === 'duplicate') {
      if (isEncrypted) throw new Error(`A locked note cannot be duplicated during restore: ${entry.id}`)
      await insertNote(c, userId, { ...input, id: undefined, title: `${entry.title} (imported)` }, ctx)
      ctx.result.createdNotes++
      return
    }
    const outcome = await updateImportedNote(ctx, existing, input, effectiveUpdatedAt)
    if (outcome === 'updated') ctx.result.updatedNotes++
    else {
      ctx.result.skippedNotes++
      if (outcome === 'conflict') addWarning(ctx.result, `${entry.title}: the current note changed during restore and was kept`)
    }
    return
  }

  const insertedId = await insertNote(c, userId, input, ctx)
  ctx.byId?.set(sourceId, {
    id: insertedId,
    title: entry.title,
    rev: 1,
    updated_at: effectiveUpdatedAt,
  })
  ctx.result.createdNotes++
}
