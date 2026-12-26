/** Portable bundle import, attachment preparation and reference rewriting helpers. */
import { LIMITS } from '@shared/constants'
import { truncateText } from '@shared/text-utils'
import { organizerColorOrNull } from '@shared/organizer-colors'
import type { ExportBundle } from '@shared/types'
import { persistAttachmentWithinQuota, rollbackPersistedAttachments, type PersistedAttachment } from '../attachments/storage'
import { selectAttachmentStorage } from '../attachments/backend'
import { attachmentIdFromCleanupTarget } from '../attachments/keys'
import type { AppBindings } from '../env'
import { applyBackupQuickAdd } from '../backup/quickadd'
import { applyBackupYouTube } from '../youtube/backup'
import { applyBackupScriptsHub } from '../scriptshub/backup'
import { sha256Hex } from '../lib/encoding'
import { isValidId, newId } from '../lib/id'
import { assertContentSize } from '../lib/request'
import { EXPORT_FORMAT } from './transfer-import-support'
import { ensureFolderPath, insertNote, planTagRestore, updateImportedNote } from './transfer-import-notes'
import { loadNoteTitleSyncSettings, syncedContentForTitle } from '../notes/note-title-sync'
import { addWarning, existingAttachmentMatches, finiteNumber, importedBundleTitle, isRecord, loadExistingNoteIndex, normalizeFolderSegment, prefetchExistingNoteIndexes, sourceKey, validTimestamp, validateAttachmentArchivePath } from './transfer-import-support'
import type { ImportContext, PreparedAttachmentCandidate } from './transfer-import-support'
import type { InsertInput } from './transfer-import-notes'
export interface SourceFolder {
  id: string
  parentId: string | null
  name: string
  icon: string | null
  color: string | null
  position?: number
  createdAt?: number
  updatedAt?: number
}

export async function importBundle(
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
      let content = rewriteAttachmentReferences(note.content, importedAttachments.idMap)
      const noteTitle = importedBundleTitle(note.title, content)
      if (note.isEncrypted !== true && content.startsWith('---')) {
        const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
        content = syncedContentForTitle(content, noteTitle, settings) ?? content
      }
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
  if (bundle.youtube !== undefined) {
    const summary = await applyBackupYouTube(c.env.DB, userId, bundle.youtube)
    if (!summary.complete) addWarning(ctx.result, 'Only part of the YouTube library was restored')
  }
}

export interface CreatedImportedAttachment {
  sourceId: string
  sourceNoteId: string | null
  persisted: PersistedAttachment
}

export interface PreparedAttachmentImport {
  idMap: Map<string, string>
  created: CreatedImportedAttachment[]
}

export async function prepareBundleAttachments(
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

export function rewriteAttachmentReferences(content: string, idMap: ReadonlyMap<string, string>): string {
  if (!idMap.size) return content
  return content.replace(
    /(\/api\/files\/)([0-9a-hjkmnp-tv-z]{26})(?=$|[?#)\]>'"\s])/g,
    (match, prefix: string, sourceId: string) => {
      const destinationId = idMap.get(sourceId)
      return destinationId ? `${prefix}${destinationId}` : match
    },
  )
}
