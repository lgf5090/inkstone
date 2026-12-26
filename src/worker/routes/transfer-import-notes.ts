/** Imported note and folder persistence helpers, tag restore planning and markdown import. */
import { LIMITS } from '@shared/constants'
import { countText, deriveExcerpt, splitFrontMatter } from '@shared/markdown-utils'
import { truncateText } from '@shared/text-utils'
import { persistAttachmentWithinQuota } from '../attachments/storage'
import type { AppBindings } from '../env'
import { TransferStore, type ExistingNoteIndex, type TagRestoreRow } from '../transfer/store'
import { consumeNoteQuota, openNoteQuotaBudget } from '../db/quota'
import { sha256Hex } from '../lib/encoding'
import { newId } from '../lib/id'
import { assertContentSize } from '../lib/request'
import { collectObsidianReferences, findObsidianAsset, mimeForAttachmentName, rewriteObsidianReferences, stripObsidianComments } from '../lib/obsidian-import'
import { loadNoteTitleSyncSettings, syncedContentForTitle } from '../notes/note-title-sync'
import { addWarning, finiteNumber, importedMarkdownTitle, isRecord, normalizeFolderSegment, parseDate, validTimestamp } from './transfer-import-support'
import type { ImportContext } from './transfer-import-support'
import type { FolderImportMetadata } from './transfer-import-support'
/**
 * The tags an export carried, reduced to rows this account may store.
 *
 * A name that is empty, too long or still holds a space or a hash is dropped rather than rejected: an
 * export is a bundle of many things, and losing one tag is a warning the client never asked for. The
 * first spelling of a name wins, which is what the case-folded key means. Writing them is
 * `store.restoreTagMetadata`.
 */
export function planTagRestore(rawTags: unknown[]): TagRestoreRow[] {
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

export async function importMarkdown(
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

export interface InsertInput {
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
export async function updateImportedNote(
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
export async function insertNote(
  c: { env: AppBindings['Bindings'] },
  userId: string,
  input: InsertInput,
  ctx: ImportContext,
): Promise<string> {
  if (!ctx.quota) ctx.quota = await openNoteQuotaBudget(c.env.DB, userId)
  consumeNoteQuota(ctx.quota)

  let id = input.id ?? newId()
  const now = Date.now()
  const created = validTimestamp(input.createdAt) || now
  const updated = Math.max(validTimestamp(input.updatedAt) || created, created)
  const deleted = validTimestamp(input.deletedAt) || null
  const position = finiteNumber(input.position) ?? created
  const isEncrypted = input.isEncrypted === true
  const title = isEncrypted ? input.title : truncateText(input.title.trim(), LIMITS.titleMaxLength)
  let content = input.content
  if (!isEncrypted && content.startsWith('---')) {
    const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
    content = syncedContentForTitle(content, title, settings) ?? content
  }
  assertContentSize(content)
  const { words, chars } = isEncrypted ? { words: 0, chars: 0 } : countText(content)

  const hash = await sha256Hex(content)
  let inserted = false
  for (let attempt = 0; attempt < 2; attempt++) {
    inserted = await ctx.store.insertNote({
      id,
      sourceId: input.id,
      folderId: input.folderId,
      title,
      content,
      excerpt: isEncrypted ? '' : deriveExcerpt(content),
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

export async function primeFolderCache(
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

export async function ensureFolderPath(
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
