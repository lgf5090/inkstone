import { Hono } from 'hono'
import { LIMITS } from '@shared/constants'
import { formatBytes } from '@shared/byte-format'
import type { ImportResult } from '@shared/types'
import type { AppBindings } from '../env'
import { pruneOrphanTags } from '../db/writes'
import { TransferStore, type ExistingNoteIndex } from '../transfer/store'
import { scheduleAiDrain } from '../mcp/ai-search'
import { assertBundleCanBeRestored, BACKUP_SHARD_TARGET_BYTES, buildJsonExport, buildSnapshot, formatStamp } from '../backup/snapshot'
import { createBackupArchive } from '../backup/archive'
import { emailBackupAttachmentPrefix } from '@shared/email/backup'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { acquireLease } from '../lib/lease'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { FORM_BODY_LIMITS, readFormDataWithinLimit } from '../lib/request'
import { readZip } from '@shared/zip'
import { buildObsidianAssetIndex } from '../lib/obsidian-import'
import { requireAuth } from '../middleware/auth'
import { importBackupFileBatch, parsePostedBackupManifest, parsePostedBackupPaths } from './transfer-import-backup'
import { previewMusicBackup } from '../music/backup'
import { importBundle } from './transfer-import-bundle'
import { importMarkdown, primeFolderCache } from './transfer-import-notes'
import { addWarning, collectAttachmentArchivePaths, isBackupControlPath, isExportBundlePath, isImportableEntryPath, isInkstoneBackupManifest, isMarkdownBackupControlPath, isMarkdownPath, mapBundleAttachmentEntries, parseImportConflict, selectCompleteZipBackup } from './transfer-import-support'
export const transferRoutes = new Hono<AppBindings>()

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
  const dryRun = form.get('dryRun') === '1'
  const restoreMusicSettings = form.get('restoreMusicSettings') !== '0'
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

  if (dryRun) {
    if (backupManifest?.music) {
      const musicPath = backupManifest.music.path.toLowerCase()
      const musicItem = selectedFiles.find((item) => item.path.replaceAll('\\', '/').toLowerCase() === musicPath)
        ?? selectedFiles.find((item) => item.path.toLowerCase().endsWith('.json'))
      if (musicItem) {
        try {
          const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(new Uint8Array(await musicItem.file.arrayBuffer()))
          const preview = await previewMusicBackup(c.env.DB, userId, text, {
            role: c.get('user')?.role,
            env: c.env,
            restoreSettings: restoreMusicSettings,
          })
          return c.json({ ...result, dryRun: true, musicPreview: preview, warnings: preview.warnings })
        } catch (error) {
          if (error instanceof ApiError) throw error
          throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
        }
      }
    }
    return c.json({ ...result, dryRun: true })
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
        restoreMusicSettings,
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
            { store, conflict, byId, folderCache, result, ftsEnabled, restoreMusicSettings },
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
