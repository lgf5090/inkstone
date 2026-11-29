import { Hono } from 'hono'
import {
  backupCompletePath,
  backupManifestPath,
  completeManifestHash,
  isSafeBackupPath,
  MARKDOWN_BACKUP_FORMAT,
  parseMarkdownBackupManifest,
  type MarkdownBackupAttachmentEntry,
  type MarkdownBackupManifest,
  type MarkdownBackupNoteEntry,
} from '@shared/backup-format'
import { LIMITS } from '@shared/constants'
import { parseNoteLockNote } from '@shared/crypto'
import { formatBytes } from '@shared/byte-format'
import { countText, deriveExcerpt, deriveTitle, splitFrontMatter } from '@shared/markdown-utils'
import { truncateText } from '@shared/text-utils'
import { organizerColorOrNull } from '@shared/organizer-colors'
import type { ExportBundle, ImportResult } from '@shared/types'
import {
  persistAttachmentWithinQuota,
  rollbackPersistedAttachments,
  type PersistedAttachment,
} from '../attachments/storage'
import {
  hasAttachmentStorage,
  selectAttachmentStorage,
} from '../attachments/backend'
import { attachmentIdFromCleanupTarget } from '../attachments/keys'
import type { AppBindings } from '../env'
import { pruneOrphanTags } from '../db/writes'
import {
  TransferStore,
  type ExistingAttachmentRow,
  type ExistingNoteIndex,
  type TagRestoreRow,
} from '../transfer/store'
import { scheduleAiDrain } from '../mcp/ai-search'
import { consumeNoteQuota, openNoteQuotaBudget, type NoteQuotaBudget } from '../db/quota'
import {
  assertBundleCanBeRestored,
  BACKUP_SHARD_TARGET_BYTES,
  buildJsonExport,
  buildSnapshot,
  formatStamp,
} from '../backup/snapshot'
import { createBackupArchive } from '../backup/archive'
import { applyBackupTemplates } from '../backup/templates'
import { applyBackupQuickAdd } from '../backup/quickadd'
import { applyBackupSubscriptions } from '../subscriptions/backup'
import { parseRssBackup } from '@shared/rss/backup'
import { restoreServerRssArticles, storeRssLibrary } from '../lib/rss-store'
import { applyBackupTodos } from '../todos/backup'
import { applyBackupMusic } from '../music/backup'
import { applyBackupReader } from '../reader/backup'
import { applyBackupInknote } from '../inknote/backup'
import { applyBackupCalendar } from '../calendar/backup'
import { applyBackupYouTube } from '../youtube/backup'
import { applyBackupScriptsHub } from '../scriptshub/backup'
import {
  backupEmailAttachmentPath,
  backupEmailRawMimePath,
  emailBackupAttachmentPrefix,
  parseEmailBackupBundle,
  type EmailBackupAttachment,
  type EmailBackupBundle,
  type EmailBackupRawMime,
} from '@shared/email/backup'
import { EMAIL_INBOUND_MAX_BYTES } from '@shared/email/model'
import { applyBackupEmail } from '../email/backup'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { acquireLease } from '../lib/lease'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { assertContentSize, FORM_BODY_LIMITS, readFormDataWithinLimit } from '../lib/request'
import { readZip, type UnzippedEntry } from '@shared/zip'
import {
  buildObsidianAssetIndex,
  collectObsidianReferences,
  findObsidianAsset,
  mimeForAttachmentName,
  rewriteObsidianReferences,
  stripObsidianComments,
  type ObsidianAssetIndex,
} from '../lib/obsidian-import'
import { requireAuth } from '../middleware/auth'

export const transferRoutes = new Hono<AppBindings>()
const EXPORT_FILE = 'inkstone-export.json'
const EXPORT_FORMAT = 'inkstone-export'
type ImportConflict = 'skip' | 'newer' | 'duplicate'
const IMPORT_CONFLICTS = new Set<ImportConflict>(['skip', 'newer', 'duplicate'])
const MAX_IMPORT_WARNINGS = 100
const EXPORT_LEASE_TTL_MS = 15 * 60_000
const EXPORT_LEASE_RENEW_MS = 5 * 60_000
/** Imports queue thousands of embeddings at once; a cron-only drain would take days. */
const IMPORT_EMBEDDING_DRAIN_ITEMS = 60

transferRoutes.use('/export', requireAuth)
transferRoutes.use('/import', requireAuth)
transferRoutes.use('/import', async (c, next) => {
  const release = await acquireLease(
    c.env.DB,
    `import_lock:${c.get('userId')}`,
    15 * 60 * 1000,
    'An import is already running. Try again later',
  )

  try {
    await next()
  } finally {
    await release()
  }
})


transferRoutes.get('/export', async (c) => {
  const userId = c.get('userId')
  const release = await acquireLease(
    c.env.DB,
    `snapshot_lock:${userId}`,
    EXPORT_LEASE_TTL_MS,
    'A backup or export is already running. Try again later',
  )
  const abort = new AbortController()
  const heartbeat = setInterval(() => {
    void release.renew().then((ok) => {
      if (!ok) abort.abort(new Error('The export lease was lost'))
    }).catch((error) => {
      console.warn('[inkstone] Export lease renewal failed:', error)
      abort.abort(error)
    })
  }, EXPORT_LEASE_RENEW_MS)
  let streaming = false
  const finish = async () => {
    clearInterval(heartbeat)
    await release()
  }
  try {
    const requestedFormat = c.req.query('format')
    const format = requestedFormat === 'json' || requestedFormat === 'shard' ? requestedFormat : 'zip'

    if (format === 'json') {
      const bundle = await buildJsonExport(c.env, userId)
      assertBundleCanBeRestored(bundle)
      return new Response(bundle as BodyInit, {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="inkstone-export-${formatStamp(new Date())}.json"`,
          'Cache-Control': 'private, no-store',
        },
      })
    }

    const afterId = format === 'shard' ? c.req.query('afterId') ?? '' : ''
    const snapshotName = format === 'shard' ? c.req.query('snapshot') ?? '' : ''
    if (afterId && !isValidId(afterId)) throw ApiError.badRequest('The backup cursor is not valid')
    if (snapshotName && !/^\d{8}-\d{6}-\d{3}$/.test(snapshotName)) {
      throw ApiError.badRequest('The backup snapshot name is not valid')
    }
    const snapshot = await buildSnapshot(c.env, userId, format === 'shard'
      ? {
        afterId,
        snapshot: snapshotName || undefined,
        maxBytes: BACKUP_SHARD_TARGET_BYTES,
        includeAuxiliary: !afterId,
      }
      : {})
    const archive = createBackupArchive(snapshot)
    const fixed = new FixedLengthStream(archive.byteLength)
    const completed = archive.stream.pipeTo(fixed.writable, { signal: abort.signal }).catch((error) => {
      console.error('[inkstone] Streaming ZIP export failed:', error)
    }).finally(finish)
    const response = new Response(fixed.readable as BodyInit, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${archive.filename}"`,
        'Cache-Control': 'private, no-store',
        ...(format === 'shard'
          ? {
            'X-Inkstone-Backup-Snapshot': snapshot.stamp,
            'X-Inkstone-Backup-Next': snapshot.nextAfterId ?? '',
            'X-Inkstone-Backup-Notes': String(snapshot.noteCount),
            'X-Inkstone-Backup-Attachments': String(snapshot.attachmentCount),
          }
          : {}),
      },
    })
    c.executionCtx.waitUntil(completed)
    streaming = true
    return response
  } finally {
    if (!streaming) await finish()
  }
})


transferRoutes.post('/import', async (c) => {
  const userId = c.get('userId')
  const { ftsEnabled } = c.get('database')
  const store = new TransferStore(c.env.DB, userId, ftsEnabled)
  const form = await readFormDataWithinLimit(c.req, FORM_BODY_LIMITS.import)

  const conflict = parseImportConflict(form.get('conflict'))
  const files = form.getAll('file').filter((f): f is File => f instanceof File)
  if (!files.length) throw ApiError.badRequest('No files were selected')
  if (files.length > LIMITS.importFilesMax) {
    throw ApiError.badRequest(`Import at most ${LIMITS.importFilesMax} files`)
  }
  const uploadBytes = files.reduce((sum, file) => sum + file.size, 0)
  if (
    !Number.isSafeInteger(uploadBytes) ||
    uploadBytes > LIMITS.importUploadMaxBytes ||
    files.some((file) => file.size > LIMITS.importUploadMaxBytes)
  ) {
    throw ApiError.tooLarge(`A single import cannot exceed ${formatBytes(LIMITS.importUploadMaxBytes)}`)
  }
  const backupManifest = parsePostedBackupManifest(form.get('backupManifest'))
  const backupPaths = parsePostedBackupPaths(form.get('backupPaths'), files.length)
  const selectedFiles = files.map((file, index) => ({
    file,
    path: backupPaths?.[index] ?? file.name,
  }))

  const result: ImportResult = {
    createdNotes: 0,
    updatedNotes: 0,
    skippedNotes: 0,
    createdFolders: 0,
    createdAttachments: 0,
    skippedAttachments: 0,
    warnings: [],
  }

  const byId = new Map<string, ExistingNoteIndex | null>()

  const folderCache = new Map<string, string>()
  if (!backupManifest || backupManifest.notes.length) {
    await primeFolderCache(store, folderCache)
  }

  if (backupManifest) {
    try {
      await importBackupFileBatch(c, userId, selectedFiles, backupManifest, {
        store,
        conflict,
        byId,
        folderCache,
        result,
        ftsEnabled,
      })
    } catch (error) {
      if (error instanceof ApiError) throw error
      throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
    }
    if (backupManifest.notes.length) {
      await pruneOrphanTags(c.env.DB, userId)
      await broadcastCursor(c)
      scheduleFtsDrain(c, 20)
      scheduleAiDrain(c, userId, IMPORT_EMBEDDING_DRAIN_ITEMS)
    }
    return c.json(result)
  }

  for (const selected of selectedFiles) {
    const file = selected.file
    const name = selected.path.toLowerCase()
    let strictBackup = false
    try {
      if (name.endsWith('.zip')) {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const zipOptions = {
          maxEntries: LIMITS.importArchiveEntriesMax,
          maxEntryBytes: LIMITS.importArchiveExpandedMaxBytes,
          maxTotalBytes: LIMITS.importArchiveExpandedMaxBytes,
        }
        const controls = await readZip(bytes, {
          ...zipOptions,
          maxEntryBytes: LIMITS.importUploadMaxBytes,
          maxTotalBytes: LIMITS.importUploadMaxBytes + 1024,
          include: isBackupControlPath,
        })
        strictBackup = controls.some((entry) =>
          isMarkdownBackupControlPath(entry.path) || isInkstoneBackupManifest(entry),
        )
        const backup = await selectCompleteZipBackup(controls)
        if (strictBackup && !backup) {
          throw new Error('The Inkstone backup ZIP is missing a valid manifest or COMPLETE marker')
        }
        if (backup) {
          if (backup.warning) addWarning(result, backup.warning)
          const expected = new Set(
            [...backup.manifest.notes, ...backup.manifest.attachments]
              .map((entry) => `${backup.rootPrefix}${entry.path}`.toLowerCase()),
          )
          if (backup.manifest.templates) {
            expected.add(`${backup.rootPrefix}${backup.manifest.templates.path}`.toLowerCase())
          }
          if (backup.manifest.automation) {
            expected.add(`${backup.rootPrefix}${backup.manifest.automation.path}`.toLowerCase())
          }
          if (backup.manifest.subscriptions) {
            expected.add(`${backup.rootPrefix}${backup.manifest.subscriptions.path}`.toLowerCase())
          }
          if (backup.manifest.rss) {
            expected.add(`${backup.rootPrefix}${backup.manifest.rss.path}`.toLowerCase())
          }
          if (backup.manifest.todos) {
            expected.add(`${backup.rootPrefix}${backup.manifest.todos.path}`.toLowerCase())
          }
          if (backup.manifest.music) {
            expected.add(`${backup.rootPrefix}${backup.manifest.music.path}`.toLowerCase())
          }
          if (backup.manifest.reader) {
            expected.add(`${backup.rootPrefix}${backup.manifest.reader.path}`.toLowerCase())
          }
          if (backup.manifest.calendar) {
            expected.add(`${backup.rootPrefix}${backup.manifest.calendar.path}`.toLowerCase())
          }
          if (backup.manifest.youtube) {
            expected.add(`${backup.rootPrefix}${backup.manifest.youtube.path}`.toLowerCase())
          }
          if (backup.manifest.scriptshub) {
            expected.add(`${backup.rootPrefix}${backup.manifest.scriptshub.path}`.toLowerCase())
          }
          if (backup.manifest.email) {
            expected.add(`${backup.rootPrefix}${backup.manifest.email.path}`.toLowerCase())
          }
          if (backup.manifest.inknote) {
            expected.add(`${backup.rootPrefix}${backup.manifest.inknote.path}`.toLowerCase())
          }
          const entries = await readZip(bytes, {
            ...zipOptions,
            maxEntryBytes: LIMITS.importUploadMaxBytes,
            include: (path) => expected.has(path.toLowerCase()),
          })
          if (entries.length !== expected.size) throw new Error('The backup ZIP is missing one or more files')
          const emailAttachmentEntries = backup.manifest.email?.includesAttachments
            ? await readZip(bytes, {
              ...zipOptions,
              maxEntryBytes: LIMITS.attachmentMaxBytes,
              include: (path) => path.toLowerCase().startsWith(
                `${backup.rootPrefix}${emailBackupAttachmentPrefix(backup.manifest!.snapshot)}`.toLowerCase(),
              ),
            })
            : []
          await importBackupFileBatch(
            c,
            userId,
            [...entries, ...emailAttachmentEntries].map((entry) => ({
              file: new File([entry.data], entry.path.split('/').at(-1) ?? 'file'),
              path: entry.path.slice(backup.rootPrefix.length),
            })),
            backup.manifest,
            { store, conflict, byId, folderCache, result, ftsEnabled },
          )
          continue
        }

        const bundles = controls.filter((entry) => isExportBundlePath(entry.path))
        const bundleEntry = bundles[0]
        if (bundles.length > 1) {
          throw new Error('The ZIP contains multiple inkstone-export.json files and is ambiguous')
        }
        if (bundleEntry) {
          const rawBundle = JSON.parse(new TextDecoder().decode(bundleEntry.data)) as unknown
          const expectedAttachmentPaths = collectAttachmentArchivePaths(rawBundle, bundleEntry.path)
          const attachmentEntries = expectedAttachmentPaths.size
            ? await readZip(bytes, {
                ...zipOptions,
                maxEntryBytes: LIMITS.attachmentMaxBytes,
                include: (path) => expectedAttachmentPaths.has(path.toLowerCase()),
              })
            : []
          await importBundle(c, userId, rawBundle, {
            store,
            conflict,
            byId,
            folderCache,
            result,
            ftsEnabled,
            attachmentEntries: mapBundleAttachmentEntries(
              attachmentEntries,
              bundleEntry.path,
            ),
          })
        } else {
          const entries = await readZip(bytes, {
            ...zipOptions,
            maxEntryBytes: LIMITS.attachmentMaxBytes,
            include: isImportableEntryPath,
          })
          const assets = buildObsidianAssetIndex(entries.filter((entry) => !isMarkdownPath(entry.path)))
          for (const entry of entries) {
            if (!isMarkdownPath(entry.path)) continue
            await importMarkdown(c, userId, entry.path, new TextDecoder().decode(entry.data), {
              store,
              folderCache,
              result,
              ftsEnabled,
              assets,
            })
          }
        }
      } else if (name.endsWith('.json')) {
        if (file.size > LIMITS.importBundleMaxBytes) {
          throw new Error(`The export file cannot exceed ${formatBytes(LIMITS.importBundleMaxBytes)}`)
        }
        await importBundle(c, userId, JSON.parse(await file.text()), {
          store,
          conflict,
          byId,
          folderCache,
          result,
          ftsEnabled,
        })
      } else if (/\.(md|markdown|txt)$/i.test(name)) {
        if (file.size > LIMITS.contentMaxBytes) {
          throw new Error(`Note content cannot exceed ${formatBytes(LIMITS.contentMaxBytes)}`)
        }
        await importMarkdown(c, userId, selected.path, await file.text(), {
          store,
          folderCache,
          result,
          ftsEnabled,
        })
      } else {
        addWarning(result, `Skipped unsupported file: ${selected.path}`)
      }
    } catch (err) {
      if (strictBackup) {
        if (err instanceof ApiError) throw err
        throw ApiError.badRequest(
          `${selected.path}: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
      addWarning(result, `${selected.path}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  await pruneOrphanTags(c.env.DB, userId)
  await broadcastCursor(c)
  scheduleFtsDrain(c, 20)
  scheduleAiDrain(c, userId, IMPORT_EMBEDDING_DRAIN_ITEMS)
  return c.json(result)
})


interface ImportContext {
  /**
   * The account's D1 access, bound once per request.
   *
   * Every statement these helpers need lives in `transfer/store.ts`; the route validates, decides and
   * shapes the answer, and asks this object for rows.
   */
  store: TransferStore
  conflict?: ImportConflict
  byId?: Map<string, ExistingNoteIndex | null>
  folderCache: Map<string, string>
  result: ImportResult
  ftsEnabled: boolean
  attachmentEntries?: Map<string, Uint8Array>
  assets?: ObsidianAssetIndex
  /**
   * One note-count snapshot budgeting the whole request. The import route holds an
   * account-level lease for its duration, so re-counting per note is pure overhead.
   */
  quota?: NoteQuotaBudget
}

interface SelectedImportFile {
  file: File
  path: string
}

interface PlannedBackupFile extends SelectedImportFile {
  note?: MarkdownBackupNoteEntry
  attachment?: MarkdownBackupAttachmentEntry
}

function parsePostedBackupManifest(value: string | File | null): MarkdownBackupManifest | null {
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

function parsePostedBackupPaths(value: string | File | null, count: number): string[] | null {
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

async function importBackupFileBatch(
  c: { env: AppBindings['Bindings'] },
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
    await applyBackupMusic(c.env.DB, userId, text)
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
    await applyBackupYouTube(c.env.DB, userId, youtube)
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

function parseEmailBundleBytes(bytes: Uint8Array): EmailBackupBundle {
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

function decodeBackupText(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new Error(`The backup file is not valid UTF-8: ${path}`)
  }
}

/** Validate every id and conflict that cannot be solved by remapping before writing any rows. */
async function assertLockedBackupCanRestore(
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
async function assertEncryptedAttachmentNotesMatch(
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

function importedNoteUpdatedAt(entry: MarkdownBackupNoteEntry): number {
  const importedUpdatedAt = validTimestamp(entry.updatedAt)
  const importedCreatedAt = validTimestamp(entry.createdAt)
  const deletedAt = entry.state === 'trash'
    ? validTimestamp(entry.deletedAt) || importedUpdatedAt || Date.now()
    : 0
  return Math.max(importedUpdatedAt || importedCreatedAt, deletedAt)
}

function encryptedAttachmentMetadataMatches(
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

async function verifyBackupEntry(
  bytes: Uint8Array,
  expectedBytes: number,
  expectedHash: string,
  path: string,
): Promise<void> {
  if (bytes.byteLength !== expectedBytes) throw new Error(`Backup file length verification failed: ${path}`)
  if ((await sha256Hex(bytes)) !== expectedHash) throw new Error(`Backup file SHA-256 verification failed: ${path}`)
}

async function importBackupAttachment(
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
async function importEncryptedBackupAttachment(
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

const BACKUP_ATTACHMENT_URL_RE =
  /(?:\.\.\/)+attachments\/([0-9a-f]{64})--[^\s<>"')\]?#]+/g

async function importBackupMarkdown(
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

interface SourceFolder {
  id: string
  parentId: string | null
  name: string
  icon: string | null
  color: string | null
  position?: number
  createdAt?: number
  updatedAt?: number
}

interface FolderImportMetadata {
  icon: string | null
  color: string | null
  position?: number
  createdAt?: number
  updatedAt?: number
}

async function importBundle(
  c: { env: AppBindings['Bindings'] },
  userId: string,
  raw: unknown,
  ctx: ImportContext,
): Promise<void> {
  const bundle = raw as ExportBundle
  if (
    bundle?.format !== EXPORT_FORMAT ||
    bundle.version !== 1 ||
    !Array.isArray(bundle.notes)
  ) {
    throw new Error('This is not a valid Inkstone export')
  }
  if (bundle.notes.length > LIMITS.importArchiveEntriesMax * 4) {
    throw new Error(`A single import supports at most ${LIMITS.importArchiveEntriesMax * 4} notes`)
  }

  if (bundle.scriptshub !== undefined) {
    const summary = await applyBackupScriptsHub(c.env, userId, bundle.scriptshub)
    if (summary.missingAssets.length) {
      addWarning(ctx.result, `${summary.missingAssets.length} ScriptsHub assets were not present in the backup`)
    }
  }

  const rawFolders = Array.isArray(bundle.folders) ? bundle.folders : []
  if (rawFolders.length > LIMITS.importArchiveEntriesMax) {
    throw new Error(`A single import supports at most ${LIMITS.importArchiveEntriesMax} folders`)
  }
  const rawTags = Array.isArray(bundle.tags) ? bundle.tags : []
  if (rawTags.length > LIMITS.importArchiveEntriesMax * 2) {
    throw new Error(`A single import supports at most ${LIMITS.importArchiveEntriesMax * 2} tags`)
  }
  const rawAttachments = Array.isArray(bundle.attachments) ? bundle.attachments : []
  if (rawAttachments.length > LIMITS.importArchiveEntriesMax) {
    throw new Error(`A single import supports at most ${LIMITS.importArchiveEntriesMax} attachments`)
  }
  const folders: SourceFolder[] = []
  const sourceFolderIds = new Set<string>()
  for (const rawFolder of rawFolders) {
    if (!isRecord(rawFolder)) continue
    const id = sourceKey(rawFolder.id)
    const name = typeof rawFolder.name === 'string' ? normalizeFolderSegment(rawFolder.name) : ''
    if (!id || !name) continue
    if (sourceFolderIds.has(id)) {
      addWarning(ctx.result, `The export contains a duplicate folder ID: ${id}`)
      continue
    }
    sourceFolderIds.add(id)
    folders.push({
      id,
      name,
      parentId: sourceKey(rawFolder.parentId) ?? null,
      icon: typeof rawFolder.icon === 'string' ? truncateText(rawFolder.icon, 8) || null : null,
      color: organizerColorOrNull(rawFolder.color),
      position: finiteNumber(rawFolder.position),
      createdAt: validTimestamp(rawFolder.createdAt),
      updatedAt: validTimestamp(rawFolder.updatedAt),
    })
  }

  const folderIdMap = new Map<string, string>()
  const sourceFolders = new Map(folders.map((folder) => [folder.id, folder]))
  const pathCache = new Map<string, { path: string; depth: number } | null>()
  const visiting = new Set<string>()
  const pathOf = (id: string): { path: string; depth: number } | null => {
    if (pathCache.has(id)) return pathCache.get(id) ?? null
    const folder = sourceFolders.get(id)
    if (!folder) return null
    if (visiting.has(id)) {
      addWarning(ctx.result, `Skipped folder with a cyclic hierarchy: ${folder.name}`)
      pathCache.set(id, null)
      return null
    }

    visiting.add(id)
    let parent: { path: string; depth: number } | null = null
    if (folder.parentId) {
      if (sourceFolders.has(folder.parentId)) {
        parent = pathOf(folder.parentId)
        if (!parent) {
          visiting.delete(id)
          pathCache.set(id, null)
          return null
        }
      } else {
        addWarning(ctx.result, `Folder ${folder.name} has a missing parent and was moved to the root`)
      }
    }
    const depth = (parent?.depth ?? 0) + 1
    if (depth > LIMITS.folderDepthMax) {
      addWarning(ctx.result, `Skipped folder deeper than ${LIMITS.folderDepthMax} levels: ${folder.name}`)
      visiting.delete(id)
      pathCache.set(id, null)
      return null
    }
    const resolved = {
      path: parent ? `${parent.path}/${folder.name}` : folder.name,
      depth,
    }
    visiting.delete(id)
    pathCache.set(id, resolved)
    return resolved
  }
  const resolvedFolders = folders
    .map((folder) => ({ folder, resolved: pathOf(folder.id) }))
    .filter((entry): entry is { folder: SourceFolder; resolved: { path: string; depth: number } } =>
      entry.resolved !== null)
    .sort((a, b) => a.resolved.depth - b.resolved.depth)

  const importedAttachments = await prepareBundleAttachments(
    c.env,
    userId,
    rawAttachments,
    ctx,
  )

  for (const { folder, resolved } of resolvedFolders) {
    const created = await ensureFolderPath(resolved.path, ctx, folder)
    if (created) folderIdMap.set(folder.id, created)
  }

  const noteIdMap = new Map<string, string>()

  const bundleSourceIds = bundle.notes
    .map((note) => (isValidId(note?.id) ? note.id : undefined))
    .filter(Boolean) as string[]
  await prefetchExistingNoteIndexes(bundleSourceIds, ctx)

  try {
    for (const note of bundle.notes) {
      if (typeof note?.content !== 'string') continue
      const content = rewriteAttachmentReferences(note.content, importedAttachments.idMap)
      try {
        assertContentSize(content)
      } catch (err) {
        ctx.result.skippedNotes++
        addWarning(
          ctx.result,
          `${typeof note.title === 'string' ? note.title : "Untitled note"}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        )
        continue
      }

      const noteTitle = importedBundleTitle(note.title, content)
      const sourceId = isValidId(note.id) ? note.id : undefined
      const importedCreatedAt = validTimestamp(note.createdAt)
      const importedUpdatedAt = validTimestamp(note.updatedAt)
      const importedDeletedAt = validTimestamp(note.deletedAt)
      const effectiveUpdatedAt = Math.max(
        importedUpdatedAt || importedCreatedAt,
        importedDeletedAt,
      )
      const existing = sourceId
        ? await loadExistingNoteIndex(sourceId, ctx)
        : null
      const sourceFolderId = sourceKey(note.folderId)
      const input: InsertInput = {
        id: sourceId,
        content,
        title: noteTitle,
        folderId: sourceFolderId ? (folderIdMap.get(sourceFolderId) ?? null) : null,
        isStarred: note.isStarred,
        isPinned: note.isPinned,
        isArchived: note.isArchived,
        position: finiteNumber(note.position),
        createdAt: importedCreatedAt,
        updatedAt: effectiveUpdatedAt,
        deletedAt: importedDeletedAt || undefined,
      }

      if (existing) {
        if (ctx.conflict === 'skip') {
          if (sourceId) noteIdMap.set(sourceId, existing.id)
          ctx.result.skippedNotes++
          continue
        }
        if (ctx.conflict === 'duplicate') {
          const duplicatedId = await insertNote(
            c,
            userId,
            { ...input, id: undefined, title: `${noteTitle} (imported)` },
            ctx,
          )
          if (sourceId) noteIdMap.set(sourceId, duplicatedId)
          ctx.result.createdNotes++
          continue
        }

        const outcome = await updateImportedNote(ctx, existing, input, effectiveUpdatedAt)
        if (outcome === 'updated') {
          if (sourceId) noteIdMap.set(sourceId, existing.id)
          ctx.result.updatedNotes++
          continue
        }
        if (outcome === 'skipped' || outcome === 'conflict') {
          if (sourceId) noteIdMap.set(sourceId, existing.id)
          ctx.result.skippedNotes++
          if (outcome === 'conflict') {
            addWarning(ctx.result, `${noteTitle}: the note changed during import, so the current version was kept`)
          }
          continue
        }
      }

      const insertedId = await insertNote(c, userId, input, ctx)
      if (sourceId) noteIdMap.set(sourceId, insertedId)
      if (sourceId) {
        ctx.byId?.set(sourceId, {
          id: insertedId,
          title: noteTitle,
          rev: 1,
          updated_at: effectiveUpdatedAt,
        })
      }
      ctx.result.createdNotes++
    }
  } finally {
    await ctx.store.setAttachmentNoteLinks(
      importedAttachments.created.map((entry) => ({
        id: entry.persisted.id,
        noteId: entry.sourceNoteId ? noteIdMap.get(entry.sourceNoteId) ?? null : null,
      })),
    )
  }

  const tagRows = planTagRestore(rawTags)
  if (tagRows.length) await ctx.store.restoreTagMetadata(tagRows)

  if (bundle.quickadd !== undefined) await applyBackupQuickAdd(c.env.DB, userId, bundle.quickadd)
  if (bundle.youtube !== undefined) await applyBackupYouTube(c.env.DB, userId, bundle.youtube)
}

interface PreparedAttachmentCandidate {
  sourceId: string
  sourceNoteId: string | null
  filename: string
  reportedMime: string
  bytes: Uint8Array
  sha256: string
  createdAt: number
}

interface CreatedImportedAttachment {
  sourceId: string
  sourceNoteId: string | null
  persisted: PersistedAttachment
}

interface PreparedAttachmentImport {
  idMap: Map<string, string>
  created: CreatedImportedAttachment[]
}

async function prepareBundleAttachments(
  env: AppBindings['Bindings'],
  userId: string,
  rawAttachments: unknown[],
  ctx: ImportContext,
): Promise<PreparedAttachmentImport> {
  const candidates: PreparedAttachmentCandidate[] = []
  const sourceIds = new Set<string>()
  const paths = new Set<string>()

  for (const raw of rawAttachments) {
    if (!isRecord(raw)) throw new Error('The attachment manifest contains an invalid entry')
    const sourceId = typeof raw.id === 'string' && isValidId(raw.id) ? raw.id : ''
    if (!sourceId) throw new Error('The attachment manifest contains an invalid ID')
    if (sourceIds.has(sourceId)) throw new Error(`The attachment manifest contains a duplicate ID: ${sourceId}`)
    sourceIds.add(sourceId)

    const path = validateAttachmentArchivePath(raw.path, sourceId)
    const pathKey = path.toLowerCase()
    if (paths.has(pathKey)) throw new Error(`The attachment manifest contains a duplicate path: ${path}`)
    paths.add(pathKey)

    const filename = typeof raw.filename === 'string' ? raw.filename : ''
    const reportedMime = typeof raw.mime === 'string' ? raw.mime : ''
    const size = raw.size
    const expectedHash = typeof raw.sha256 === 'string' ? raw.sha256.toLowerCase() : ''
    if (!filename || filename.length > 180) throw new Error(`Invalid attachment filename: ${sourceId}`)
    if (!reportedMime || reportedMime.length > 255) throw new Error(`Invalid attachment type: ${filename}`)
    if (!Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > LIMITS.attachmentMaxBytes) {
      throw new Error(`Invalid attachment size: ${filename}`)
    }
    if (!/^[0-9a-f]{64}$/.test(expectedHash)) throw new Error(`Invalid attachment checksum: ${filename}`)

    const bytes = ctx.attachmentEntries?.get(pathKey)
    if (!bytes) {
      ctx.result.skippedAttachments++
      addWarning(ctx.result, `${filename}: attachment bytes are missing from the backup and were not restored`)
      continue
    }
    if (bytes.byteLength !== size) throw new Error(`Attachment length verification failed: ${filename}`)
    if ((await sha256Hex(bytes)) !== expectedHash) throw new Error(`Attachment SHA-256 verification failed: ${filename}`)

    candidates.push({
      sourceId,
      sourceNoteId:
        typeof raw.noteId === 'string' && isValidId(raw.noteId) ? raw.noteId : null,
      filename,
      reportedMime,
      bytes,
      sha256: expectedHash,
      createdAt: validTimestamp(raw.createdAt) || Date.now(),
    })
  }

  if (!candidates.length) return { idMap: new Map(), created: [] }
  if (!selectAttachmentStorage(env)) {
    throw new Error('This instance has no R2 or Workers KV attachment binding and cannot restore attachments')
  }

  const existingAttachments = await ctx.store.attachmentsByIds(
    candidates.map((candidate) => candidate.sourceId),
  )
  // The store already matched every key to a source id by its segments, so this only recovers the id
  // the same way to decide which restore needs the "old bytes still pending" warning.
  const pendingCleanupIds = new Set<string>()
  for (const objectKey of await ctx.store.pendingCleanupObjectKeys(
    candidates.map((candidate) => candidate.sourceId),
  )) {
    const id = attachmentIdFromCleanupTarget(objectKey, userId)
    if (id) pendingCleanupIds.add(id)
  }
  const idMap = new Map<string, string>()
  const created: CreatedImportedAttachment[] = []
  const reservedIds = new Set([...existingAttachments.values()].map((attachment) => attachment.id))

  try {
    for (const candidate of candidates) {
      const existing = existingAttachments.get(candidate.sourceId)
      if (existing?.user_id === userId) {
        const matches = await existingAttachmentMatches(env, existing, candidate)
        if (matches) {
          idMap.set(candidate.sourceId, existing.id)
          ctx.result.skippedAttachments++
          continue
        }
        addWarning(ctx.result, `${candidate.filename}: an existing attachment with this ID has different content, so a new attachment was restored`)
      }

      const pendingOldObject = pendingCleanupIds.has(candidate.sourceId)
      let destinationId = existing || pendingOldObject ? newId() : candidate.sourceId
      if (!existing && pendingOldObject) {
        addWarning(ctx.result, `${candidate.filename}: restored with a new internal ID while old attachment bytes await cleanup`)
      }
      while (
        reservedIds.has(destinationId) ||
        (destinationId !== candidate.sourceId && sourceIds.has(destinationId))
      ) {
        destinationId = newId()
      }
      reservedIds.add(destinationId)
      idMap.set(candidate.sourceId, destinationId)

      const persisted = await persistAttachmentWithinQuota(env, {
        id: destinationId,
        userId,
        scope: 'notes',
        noteId: null,
        filename: candidate.filename,
        reportedMime: candidate.reportedMime,
        bytes: candidate.bytes,
        createdAt: candidate.createdAt,
      })
      created.push({
        sourceId: candidate.sourceId,
        sourceNoteId: candidate.sourceNoteId,
        persisted,
      })
    }
    await ctx.store.upsertImportMappings(
      'attachment',
      created.map((entry) => ({ sourceId: entry.sourceId, targetId: entry.persisted.id })),
    )
  } catch (error) {
    await rollbackPersistedAttachments(
      env,
      created.map((entry) => entry.persisted),
    ).catch((rollbackError) => {
      console.warn('[inkstone] Attachment import rollback was incomplete; the cleanup queue will continue:', rollbackError)
    })
    throw error
  }

  ctx.result.createdAttachments += created.length
  return { idMap, created }
}

async function existingAttachmentMatches(
  env: AppBindings['Bindings'],
  row: ExistingAttachmentRow,
  candidate: PreparedAttachmentCandidate,
): Promise<boolean> {
  if (row.size !== candidate.bytes.byteLength || row.sha256 !== candidate.sha256) return false
  // sha256/size were computed at persist time; re-downloading every matching
  // object to re-hash it doubles import transfer for no extra assurance.
  return hasAttachmentStorage(env, row.storage)
}

function rewriteAttachmentReferences(content: string, idMap: ReadonlyMap<string, string>): string {
  if (!idMap.size) return content
  return content.replace(
    /(\/api\/files\/)([0-9a-hjkmnp-tv-z]{26})(?=$|[?#)\]>'"\s])/g,
    (match, prefix: string, sourceId: string) => {
      const destinationId = idMap.get(sourceId)
      return destinationId ? `${prefix}${destinationId}` : match
    },
  )
}

/**
 * Fill the request's note cache for ids it has not asked about yet.
 *
 * The lookup itself — the ids, the mappings, the notes behind them — is `store.noteIndexesBySourceIds`.
 * What stays here is the cache: ids already answered are not asked again, and an id the account does
 * not own is recorded as "known absent" so a later note in the same import does not re-query it.
 */
async function prefetchExistingNoteIndexes(
  sourceIds: readonly string[],
  ctx: ImportContext,
): Promise<void> {
  if (!ctx.byId) ctx.byId = new Map()
  const uniqueNeeded = Array.from(new Set(sourceIds.filter((id) => !ctx.byId!.has(id))))
  if (!uniqueNeeded.length) return

  const found = await ctx.store.noteIndexesBySourceIds(uniqueNeeded)
  for (const [sourceId, note] of found) ctx.byId.set(sourceId, note)
  for (const id of uniqueNeeded) {
    if (!ctx.byId.has(id)) {
      ctx.byId.set(id, null)
    }
  }
}

/**
 * The note this account already owns for an export id, answered from the cache when it can be.
 */
async function loadExistingNoteIndex(
  id: string,
  ctx: ImportContext,
): Promise<ExistingNoteIndex | null> {
  if (ctx.byId?.has(id)) return ctx.byId.get(id) ?? null
  const row = await ctx.store.noteIndexBySourceId(id)
  ctx.byId?.set(id, row ?? null)
  return row ?? null
}

/**
 * The tags an export carried, reduced to rows this account may store.
 *
 * A name that is empty, too long or still holds a space or a hash is dropped rather than rejected: an
 * export is a bundle of many things, and losing one tag is a warning the client never asked for. The
 * first spelling of a name wins, which is what the case-folded key means. Writing them is
 * `store.restoreTagMetadata`.
 */
function planTagRestore(rawTags: unknown[]): TagRestoreRow[] {
  const byName = new Map<string, TagRestoreRow>()
  for (const raw of rawTags) {
    if (!isRecord(raw) || typeof raw.name !== 'string') continue
    const name = raw.name.trim().replace(/^#+/, '')
    if (!name || name.length > LIMITS.tagNameMaxLength || /[\s#]/.test(name)) continue
    byName.set(name.toLocaleLowerCase(), {
      id: newId(),
      name,
      color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color.trim())
        ? raw.color.trim()
        : null,
    })
  }
  return [...byName.values()]
}

async function importMarkdown(
  c: { env: AppBindings['Bindings'] },
  userId: string,
  path: string,
  text: string,
  ctx: ImportContext,
): Promise<void> {
  assertContentSize(text)

  const { meta } = splitFrontMatter(text)
  const normalizedPath = path.replace(/\\/g, '/')
  const dir = normalizedPath.split('/').slice(0, -1).filter(Boolean)
  if (dir[0]?.toLowerCase() === 'notes') dir.shift()
  const folderId = dir.length ? await ensureFolderPath(dir.join('/'), ctx) : null

  const filename = normalizedPath.split('/').pop() ?? path
  let content = stripObsidianComments(text)
  if (ctx.assets) {
    const assetDir = normalizedPath.split('/').slice(0, -1).join('/')
    const references = collectObsidianReferences(content)
    const replacements = new Map<string, string>()
    for (const reference of references) {
      if (replacements.has(reference)) continue
      const asset = findObsidianAsset(ctx.assets, reference, assetDir)
      if (!asset) continue
      try {
        const persisted = await persistAttachmentWithinQuota(c.env, {
          id: newId(),
          userId,
          scope: 'notes',
          noteId: null,
          filename: asset.name,
          reportedMime: mimeForAttachmentName(asset.name),
          bytes: asset.bytes,
          createdAt: Date.now(),
        })
        replacements.set(reference, `/api/files/${persisted.id}`)
        ctx.result.createdAttachments++
      } catch (error) {
        addWarning(ctx.result, `${asset.name}: a referenced file could not be imported`)
      }
    }
    if (replacements.size) {
      content = rewriteObsidianReferences(content, (reference) => replacements.get(reference) ?? null)
    }
  }
  const title = importedMarkdownTitle(meta, content, filename.replace(/\.(md|markdown|txt)$/i, ''))

  await insertNote(
    c,
    userId,
    {
      content,
      title,
      folderId,
      isStarred: meta.starred === 'true',
      isPinned: meta.pinned === 'true',
      isArchived: meta.archived === 'true',
      createdAt: parseDate(meta.created),
      updatedAt: parseDate(meta.updated),
    },
    ctx,
  )
  ctx.result.createdNotes++
}

interface InsertInput {
  id?: string
  content: string
  title: string
  folderId: string | null
  isStarred?: boolean
  isPinned?: boolean
  isArchived?: boolean
  isEncrypted?: boolean
  position?: number
  createdAt?: number
  updatedAt?: number
  deletedAt?: number
}

/**
 * Apply a re-imported note over the one this account already has, if it is newer.
 *
 * The three answers the caller cannot derive on its own are the whole contract: `missing` (the note is
 * gone), `skipped` (what is stored is already at least as new) and `conflict` (someone edited it
 * between the read and the guarded write, so the current version was kept). Which of the counters a
 * result moves, and whether the client is warned, is the caller's business.
 */
async function updateImportedNote(
  ctx: ImportContext,
  existing: ExistingNoteIndex,
  input: InsertInput,
  importedUpdatedAt: number,
): Promise<'updated' | 'skipped' | 'conflict' | 'missing'> {
  const current = await ctx.store.noteForImport(existing.id)
  if (!current) return 'missing'
  const isEncrypted = input.isEncrypted === true
  if ((current.is_encrypted === 1) !== isEncrypted) {
    throw new Error(`The note encryption state conflicts with the backup: ${current.id}`)
  }
  if (!importedUpdatedAt || current.updated_at >= importedUpdatedAt) return 'skipped'

  const title = isEncrypted ? input.title : truncateText(input.title.trim(), LIMITS.titleMaxLength)
  const { words, chars } = isEncrypted ? { words: 0, chars: 0 } : countText(input.content)
  const hash = await sha256Hex(input.content)
  const nextRev = current.rev + 1
  const updatedAt = validTimestamp(input.updatedAt) || importedUpdatedAt
  const createdAt = Math.min(validTimestamp(input.createdAt) || current.created_at, updatedAt)
  const deletedAt = validTimestamp(input.deletedAt) || null
  const position = finiteNumber(input.position) ?? current.position

  const applied = await ctx.store.updateImportedNote({
    noteId: current.id,
    previousRev: current.rev,
    nextRev,
    previousTitle: current.title,
    previousContent: current.content,
    title,
    content: input.content,
    excerpt: isEncrypted ? '' : deriveExcerpt(input.content),
    words,
    chars,
    contentHash: hash,
    folderId: input.folderId,
    isPinned: input.isPinned === undefined ? current.is_pinned : input.isPinned ? 1 : 0,
    isStarred: input.isStarred === undefined ? current.is_starred : input.isStarred ? 1 : 0,
    isArchived: input.isArchived === undefined ? current.is_archived : input.isArchived ? 1 : 0,
    isEncrypted,
    position,
    createdAt,
    updatedAt,
    deletedAt,
    keepsRevision: !isEncrypted && (current.content !== input.content || current.title !== title),
  })
  if (!applied) return 'conflict'
  existing.title = title
  existing.rev = nextRev
  existing.updated_at = updatedAt
  return 'updated'
}

/**
 * Create one note from an import and return the id it ended up with.
 *
 * Size and quota are checked here, the timestamps and the title are decided here, and an id the export
 * carried is offered once and replaced with a fresh one if the insert loses the collision — which is
 * the only reason a re-import of the same export cannot overwrite a note another account owns. The
 * writing itself is `store.insertNote`.
 */
async function insertNote(
  c: { env: AppBindings['Bindings'] },
  userId: string,
  input: InsertInput,
  ctx: ImportContext,
): Promise<string> {
  assertContentSize(input.content)
  if (!ctx.quota) ctx.quota = await openNoteQuotaBudget(c.env.DB, userId)
  consumeNoteQuota(ctx.quota)

  let id = input.id ?? newId()
  const now = Date.now()
  const created = validTimestamp(input.createdAt) || now
  const updated = Math.max(validTimestamp(input.updatedAt) || created, created)
  const deleted = validTimestamp(input.deletedAt) || null
  const position = finiteNumber(input.position) ?? created
  const isEncrypted = input.isEncrypted === true
  const { words, chars } = isEncrypted ? { words: 0, chars: 0 } : countText(input.content)
  const title = isEncrypted ? input.title : truncateText(input.title.trim(), LIMITS.titleMaxLength)

  const hash = await sha256Hex(input.content)
  let inserted = false
  for (let attempt = 0; attempt < 2; attempt++) {
    inserted = await ctx.store.insertNote({
      id,
      sourceId: input.id,
      folderId: input.folderId,
      title,
      content: input.content,
      excerpt: isEncrypted ? '' : deriveExcerpt(input.content),
      words,
      chars,
      contentHash: hash,
      isPinned: input.isPinned === true ? 1 : 0,
      isStarred: input.isStarred === true ? 1 : 0,
      isArchived: input.isArchived === true ? 1 : 0,
      isEncrypted,
      position,
      createdAt: created,
      updatedAt: updated,
      deletedAt: deleted,
    })
    if (inserted) break
    if (isEncrypted) throw new Error(`The locked note id is no longer available: ${input.id}`)
    id = newId()
  }
  if (!inserted) throw new Error('Could not generate a unique note ID')
  return id
}

async function primeFolderCache(
  store: TransferStore,
  cache: Map<string, string>,
): Promise<void> {
  const results = await store.folderPathRows()

  const byId = new Map(results.map((r) => [r.id, r]))
  const pathOf = (id: string, guard = 0): string => {
    const folder = byId.get(id)
    if (!folder || guard > 16) return ''
    const parent = folder.parent_id ? pathOf(folder.parent_id, guard + 1) : ''
    return parent ? `${parent}/${folder.name}` : folder.name
  }
  for (const row of results) {
    const path = pathOf(row.id)
    if (path) cache.set(path.toLowerCase(), row.id)
  }
}

async function ensureFolderPath(
  path: string,
  ctx: ImportContext,
  finalMetadata?: FolderImportMetadata,
): Promise<string | null> {
  const rawSegments = path
    .split('/')
    .map((segment) => normalizeFolderSegment(segment))
    .filter(Boolean)
  if (rawSegments.length > LIMITS.folderDepthMax) {
    addWarning(ctx.result, `Folder path exceeds ${LIMITS.folderDepthMax} levels and was truncated: ${path}`)
  }
  const segments = rawSegments.slice(0, LIMITS.folderDepthMax)
  if (!segments.length) return null

  let parentId: string | null = null
  let accumulated = ''

  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
    const segment = segments[segmentIndex]!
    accumulated = accumulated ? `${accumulated}/${segment}` : segment
    const key = accumulated.toLowerCase()
    const cached = ctx.folderCache.get(key)
    if (cached) {
      parentId = cached
      continue
    }

    const id = newId()
    const now = Date.now()
    const isFinal = segmentIndex === segments.length - 1
    const createdAt = isFinal ? validTimestamp(finalMetadata?.createdAt) || now : now
    const updatedAt = isFinal
      ? Math.max(createdAt, validTimestamp(finalMetadata?.updatedAt) || createdAt)
      : now
    const position = isFinal ? finiteNumber(finalMetadata?.position) ?? now : now
    const icon = isFinal ? finalMetadata?.icon ?? null : null
    const color = isFinal ? finalMetadata?.color ?? null : null
    const created = await ctx.store.createFolderSegment({
      id,
      parentId,
      name: segment,
      icon,
      color,
      position,
      createdAt,
      updatedAt,
    })

    let resolvedId = id
    if (created) {
      ctx.result.createdFolders++
    } else {
      const existingId = await ctx.store.existingFolderId(parentId, segment)
      if (!existingId) throw new Error(`Could not create folder: ${segment}`)
      resolvedId = existingId
    }

    ctx.folderCache.set(key, resolvedId)
    parentId = resolvedId
  }
  return parentId
}

function parseDate(value: string | undefined): number {
  if (!value) return 0
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}

function validTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(Math.trunc(value), Date.now() + 5 * 60 * 1000)
    : 0
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000_000_000
    ? value
    : undefined
}

function normalizeFolderSegment(value: string): string {
  const normalized = value
    .replace(/[\u0000-\u001f/\\]/g, '-')
    .trim()
  return truncateText(normalized, LIMITS.folderNameMaxLength).trim()
}

function isExportBundlePath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower === EXPORT_FILE || lower.endsWith(`/${EXPORT_FILE}`)
}

function isBackupControlPath(path: string): boolean {
  const lower = path.toLowerCase()
  return isExportBundlePath(path) ||
    lower === 'manifest.json' || lower.endsWith('/manifest.json') ||
    lower === 'complete' || lower.endsWith('/complete') ||
    isMarkdownBackupControlPath(path)
}

function isMarkdownBackupControlPath(path: string): boolean {
  return /(?:^|\/)snapshots\/\d{8}-\d{6}-\d{3}\/(?:manifest\.json|complete|readme\.txt)$/i.test(path)
}

function isInkstoneBackupManifest(entry: UnzippedEntry): boolean {
  if (!/(?:^|\/)manifest\.json$/i.test(entry.path)) return false
  try {
    const raw = JSON.parse(new TextDecoder().decode(entry.data)) as unknown
    return isRecord(raw) && raw.format === MARKDOWN_BACKUP_FORMAT
  } catch {
    return false
  }
}

async function selectCompleteZipBackup(entries: readonly UnzippedEntry[]): Promise<{
  manifest: MarkdownBackupManifest
  rootPrefix: string
  warning: string | null
} | null> {
  const byPath = new Map(entries.map((entry) => [entry.path.toLowerCase(), entry]))
  const candidates: Array<{
    entry: UnzippedEntry
    manifest: MarkdownBackupManifest
    rootPrefix: string
    complete: UnzippedEntry | undefined
  }> = []
  let manifestSeen = false
  const skipped: string[] = []

  for (const entry of entries) {
    if (!/(?:^|\/)manifest\.json$/i.test(entry.path)) continue
    const legacyPath = /(?:^|\/)snapshots\/\d{8}-\d{6}-\d{3}\/manifest\.json$/i.test(entry.path)
    const directory = entry.path.slice(0, entry.path.lastIndexOf('/') + 1)
    const siblingComplete = byPath.get(`${directory}complete`.toLowerCase())
    let raw: unknown
    try {
      raw = JSON.parse(new TextDecoder().decode(entry.data))
    } catch {
      if (legacyPath || siblingComplete) manifestSeen = true
      if (siblingComplete) throw new Error(`The completed backup has an invalid manifest: ${entry.path}`)
      continue
    }
    const declaresInkstone = isRecord(raw) && raw.format === MARKDOWN_BACKUP_FORMAT
    if (legacyPath || declaresInkstone) manifestSeen = true
    const manifest = parseMarkdownBackupManifest(raw)
    if (!manifest) {
      if (siblingComplete && declaresInkstone) {
        throw new Error(`The completed backup has an invalid or unsupported manifest: ${entry.path}`)
      }
      continue
    }
    const suffix = backupManifestPath(manifest.snapshot, manifest.version)
    if (!entry.path.toLowerCase().endsWith(suffix.toLowerCase())) {
      if (siblingComplete) throw new Error(`The backup manifest is in an invalid path: ${entry.path}`)
      continue
    }
    const rootPrefix = entry.path.slice(0, entry.path.length - suffix.length)
    candidates.push({
      entry,
      manifest,
      rootPrefix,
      complete: byPath.get(
        `${rootPrefix}${backupCompletePath(manifest.snapshot, manifest.version)}`.toLowerCase(),
      ),
    })
  }

  candidates.sort((a, b) => b.manifest.snapshot.localeCompare(a.manifest.snapshot))
  for (const { entry, manifest, rootPrefix, complete } of candidates) {
    if (!complete) {
      skipped.push(manifest.snapshot)
      continue
    }
    const declaredHash = completeManifestHash(new TextDecoder().decode(complete.data))
    const actualHash = await sha256Hex(entry.data)
    if (!declaredHash || declaredHash !== actualHash) {
      throw new Error(`The COMPLETE marker does not match ${entry.path}`)
    }
    return {
      manifest,
      rootPrefix,
      warning: skipped.length
        ? `A newer snapshot (${skipped[0]}) was incomplete, so the newest complete snapshot was restored instead`
        : null,
    }
  }

  if (manifestSeen) throw new Error('The ZIP contains an incomplete Inkstone backup without a valid COMPLETE marker')
  return null
}

function collectAttachmentArchivePaths(raw: unknown, bundlePath: string): Set<string> {
  const expected = new Set<string>()
  if (!isRecord(raw) || !Array.isArray(raw.attachments)) return expected
  const base = bundleDirectory(bundlePath)
  for (const attachment of raw.attachments) {
    if (!isRecord(attachment) || typeof attachment.id !== 'string') {
      throw new Error('The attachment manifest contains an invalid entry')
    }
    const path = validateAttachmentArchivePath(attachment.path, attachment.id)
    expected.add(`${base}${path}`.toLowerCase())
  }
  return expected
}

function mapBundleAttachmentEntries(
  entries: readonly UnzippedEntry[],
  bundlePath: string,
): Map<string, Uint8Array> {
  const base = bundleDirectory(bundlePath)
  const baseLower = base.toLowerCase()
  const mapped = new Map<string, Uint8Array>()
  for (const entry of entries) {
    if (!entry.path.toLowerCase().startsWith(baseLower)) continue
    mapped.set(entry.path.slice(base.length).toLowerCase(), entry.data)
  }
  return mapped
}

function bundleDirectory(bundlePath: string): string {
  const slash = bundlePath.lastIndexOf('/')
  return slash >= 0 ? bundlePath.slice(0, slash + 1) : ''
}

function validateAttachmentArchivePath(value: unknown, sourceId: string): string {
  if (typeof value !== 'string' || !value || value.length > 512 || value.includes('\\')) {
    throw new Error(`Invalid attachment path: ${sourceId}`)
  }
  const segments = value.split('/')
  if (
    segments.length !== 3 ||
    segments[0] !== 'attachments' ||
    segments[1] !== sourceId ||
    !segments[2] ||
    segments[2] === '.' ||
    segments[2] === '..' ||
    /[\u0000-\u001f]/.test(segments[2])
  ) {
    throw new Error(`Invalid attachment path: ${sourceId}`)
  }
  return value
}

function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|txt)$/i.test(path)
}

function isImportableEntryPath(path: string): boolean {
  return isMarkdownPath(path) || /\.(png|jpe?g|gif|webp|avif|svg|pdf)$/i.test(path)
}

function isImportConflict(value: unknown): value is ImportConflict {
  return typeof value === 'string' && IMPORT_CONFLICTS.has(value as ImportConflict)
}

export function parseImportConflict(value: unknown): ImportConflict {
  if (value === null || value === undefined) return 'newer'
  if (isImportConflict(value)) return value
  throw ApiError.badRequest('conflict must be skip, newer, or duplicate')
}

export function importedBundleTitle(title: unknown, content: string): string {
  return typeof title === 'string'
    ? truncateText(title.trim(), LIMITS.titleMaxLength)
    : deriveTitle(content)
}

export function importedMarkdownTitle(
  meta: Record<string, string>,
  content: string,
  filenameFallback: string,
): string {
  return Object.prototype.hasOwnProperty.call(meta, 'title')
    ? truncateText(meta.title!.trim(), LIMITS.titleMaxLength)
    : deriveTitle(content, filenameFallback)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sourceKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim()
  return key && key.length <= 128 ? key : undefined
}

function addWarning(result: ImportResult, message: string): void {
  if (result.warnings.length < MAX_IMPORT_WARNINGS - 1) {
    result.warnings.push(truncateText(message, 600))
  } else if (result.warnings.length === MAX_IMPORT_WARNINGS - 1) {
    result.warnings.push('Additional import warnings were omitted')
  }
}
