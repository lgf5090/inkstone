/** Note Composer: extract a selection into a note and merge notes into a new note atomically. */
import { LIMITS } from '@shared/constants'
import { countText, deriveExcerpt, deriveTitle, extractTags, normalizeLinkKey, parseFrontMatter, setFrontMatterValue, sortTagNames } from '@shared/markdown-utils'
import { duplicateNoteTitle, truncateText, utf8ByteLength } from '@shared/text-utils'
import type { NoteRow } from '../db/rows'
import { NOTE_COLUMNS_FULL, splitTags } from '../db/rows'
import { buildNoteDerivedStatements } from '../db/writes'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { noteIndexQueueStatement } from '../mcp/ai-search'
import { trashPurgeStatements } from './notes-purge'

export interface ExtractNoteTargetNew {
  title?: string
  folderId?: string | null
}

export interface ExtractNoteInput {
  sourceId: string
  from: number
  to: number
  target: { id: string } | ExtractNoteTargetNew
  replace: 'link' | 'embed' | 'none'
  includeTags?: boolean
  now?: number
}

export interface ExtractNoteOutcome {
  source: NoteRow
  target: NoteRow
  changeSeq: number | undefined
  createdTarget: boolean
}

export interface MergeIntoNewInput {
  target: NoteRow
  sources: NoteRow[]
  keepSources: boolean
  now: number
}

export interface MergeIntoNewOutcome {
  row: NoteRow
  changeSeq: number | undefined
  merged: number
  keptSources: boolean
  tooLarge: boolean
}

async function loadRow(db: D1Database, userId: string, id: string): Promise<NoteRow> {
  if (!isValidId(id)) throw ApiError.badRequest('Note id is not valid')
  const row = await db.prepare(`SELECT ${NOTE_COLUMNS_FULL} FROM notes n WHERE n.id = ?1 AND n.user_id = ?2`)
    .bind(id, userId).first<NoteRow>()
  if (!row) throw ApiError.notFound('Note not found')
  return row
}

function stateSql(alias = ''): string {
  const p = alias ? `${alias}.` : ''
  return `${p}id = ? AND ${p}user_id = ? AND ${p}rev = ? AND ${p}content_hash = ? AND ${p}title = ? AND ${p}updated_at = ?
    AND ${p}deleted_at IS NULL AND ${p}is_encrypted = 0`
}

function stateValues(row: NoteRow, userId: string): unknown[] {
  return [row.id, userId, row.rev, row.content_hash, row.title, row.updated_at]
}

function postStateSql(): string {
  return `EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id = ? AND rev = ?
    AND content_hash = ? AND title = ? AND updated_at = ?)`
}

function snapshotStatement(db: D1Database, userId: string, row: NoteRow, now: number): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO note_versions (id, note_id, user_id, title, content, size, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id = ? AND rev = ?
        AND content_hash = ? AND title = ? AND updated_at = ?
        AND deleted_at IS NULL AND is_encrypted = 0)`,
  ).bind(
    newId(), row.id, userId, row.title, row.content, utf8ByteLength(row.content), now,
    row.id, userId, row.rev, row.content_hash, row.title, row.updated_at,
  )
}

function changeStatement(db: D1Database, userId: string, noteId: string, now: number, guard: string, guardBinds: unknown[]): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO changes (user_id, entity, entity_id, op, at)
     SELECT ?, 'note', ?, 'upsert', ? WHERE ${guard}
     RETURNING seq`,
  ).bind(userId, noteId, now, ...guardBinds)
}

function readbackStatement(db: D1Database, userId: string, id: string): D1PreparedStatement {
  return db.prepare(`SELECT ${NOTE_COLUMNS_FULL} FROM notes n WHERE n.id = ?1 AND n.user_id = ?2`).bind(id, userId)
}

function readbackRow(result: D1Result<unknown> | undefined): NoteRow | null {
  return ((result as D1Result<NoteRow> | undefined)?.results?.[0]) ?? null
}

function changeSeqOf(result: D1Result<unknown> | undefined): number | undefined {
  return ((result as D1Result<{ seq: number }> | undefined)?.results?.[0])?.seq
}

function mergeBody(row: NoteRow): string {
  return parseFrontMatter(row.content).body.trim()
}

function mergedContent(target: NoteRow, sources: NoteRow[]): { content: string; tags: string[] } | null {
  const targetTags = sortTagNames([...new Set([...splitTags(target.tag_names), ...extractTags(target.content)])])
  const tags = sortTagNames([...new Set([
    ...targetTags,
    ...sources.flatMap((source) => [...splitTags(source.tag_names), ...extractTags(source.content)]),
  ])])
  const sections = [
    target.content.trimEnd(),
    ...sources.map((source) => {
      const title = source.title.replace(/\s+/g, ' ').trim()
      const body = mergeBody(source)
      return `## ${title}${body ? `\n\n${body}` : ''}`
    }),
  ].filter(Boolean)
  let content = sections.join('\n\n---\n\n')
  if (JSON.stringify(tags) !== JSON.stringify(targetTags)) content = setFrontMatterValue(content, 'tags', tags)
  if (utf8ByteLength(content) > LIMITS.contentMaxBytes) return null
  return { content, tags }
}

function tagFrontMatter(content: string, currentTags: string[], nextTags: string[]): string {
  if (JSON.stringify(currentTags) === JSON.stringify(nextTags)) return content
  return setFrontMatterValue(content, 'tags', nextTags)
}

export async function extractNoteSection(
  db: D1Database,
  userId: string,
  ftsEnabled: boolean,
  input: ExtractNoteInput,
): Promise<ExtractNoteOutcome> {
  const now = input.now ?? Date.now()
  if (!Number.isInteger(input.from) || !Number.isInteger(input.to) || input.from < 0 || input.from >= input.to) {
    throw ApiError.badRequest('from and to must be integers with 0 <= from < to')
  }
  if (!['link', 'embed', 'none'].includes(input.replace)) {
    throw ApiError.badRequest('replace must be link, embed, or none')
  }
  const source = await loadRow(db, userId, input.sourceId)
  if (input.to > source.content.length) throw ApiError.badRequest('to must not exceed the source content length')
  if (source.deleted_at !== null) throw ApiError.conflict('The source note is in the trash')
  if (source.is_encrypted === 1) throw ApiError.conflict('The source note is locked; unlock it before extracting')
  const selected = source.content.slice(input.from, input.to)
  if (!selected.length) throw ApiError.badRequest('The selected range is empty')
  if (utf8ByteLength(selected) > LIMITS.contentMaxBytes) throw ApiError.tooLarge('Extracted content exceeds the note content limit')

  const existingId = 'id' in input.target && typeof input.target.id === 'string' ? input.target.id : null
  let existingTarget: NoteRow | null = null
  if (existingId) {
    if (existingId === source.id) throw ApiError.badRequest('Source and target must be different notes')
    existingTarget = await loadRow(db, userId, existingId)
    if (existingTarget.deleted_at !== null) throw ApiError.conflict('The target note is in the trash')
    if (existingTarget.is_encrypted === 1) throw ApiError.conflict('The target note is locked; unlock it before extracting')
  } else {
    const rawFolderId = 'folderId' in input.target ? input.target.folderId ?? null : null
    if (rawFolderId !== null) {
      if (!isValidId(rawFolderId)) throw ApiError.badRequest('folderId must be a valid folder id')
      const folder = await db.prepare(`SELECT 1 AS ok FROM folders WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL`)
        .bind(rawFolderId, userId).first<{ ok: number }>()
      if (!folder) throw ApiError.badRequest('Folder not found')
    }
  }

  const sourceTags = [...splitTags(source.tag_names), ...extractTags(source.content)]
  const selectionTags = extractTags(selected)
  const includeTags = input.includeTags === true
  const newTitle = existingTarget
    ? existingTarget.title
    : truncateText(
      ('title' in input.target && typeof input.target.title === 'string' && input.target.title.trim()
        ? input.target.title.trim()
        : deriveTitle(selected)),
      LIMITS.titleMaxLength,
    ) || 'Untitled note'
  const newIdValue = existingId ?? newId()
  const newFolderId = existingTarget
    ? existingTarget.folder_id
    : ('folderId' in input.target ? input.target.folderId ?? null : null)

  let targetContent = selected
  if (!existingTarget) {
    const nextTags = sortTagNames([...new Set([...selectionTags, ...(includeTags ? sourceTags : [])])])
    targetContent = tagFrontMatter(targetContent, selectionTags, nextTags)
  } else {
    const targetTags = sortTagNames([...new Set([...splitTags(existingTarget.tag_names), ...extractTags(existingTarget.content)])])
    const nextTags = sortTagNames([...new Set([...targetTags, ...selectionTags, ...(includeTags ? sourceTags : [])])])
    targetContent = [existingTarget.content.trimEnd(), selected.trim()].filter(Boolean).join('\n\n')
    targetContent = tagFrontMatter(targetContent, targetTags, nextTags)
  }
  if (utf8ByteLength(targetContent) > LIMITS.contentMaxBytes) throw ApiError.tooLarge('Target note content exceeds the limit')

  const replacement = input.replace === 'link' ? `[[${newTitle}]]` : input.replace === 'embed' ? `![[${newTitle}]]` : ''
  const nextSourceContent = source.content.slice(0, input.from) + replacement + source.content.slice(input.to)
  if (utf8ByteLength(nextSourceContent) > LIMITS.contentMaxBytes) throw ApiError.tooLarge('Source note content exceeds the limit')

  const [sourceHash, targetHash] = await Promise.all([sha256Hex(nextSourceContent), sha256Hex(targetContent)])
  const sourceCounts = countText(nextSourceContent)
  const targetCounts = countText(targetContent)
  const sourcePreValues = stateValues(source, userId)
  const targetPreValues = existingTarget ? stateValues(existingTarget, userId) : []
  const sourcePostValues = [source.id, userId, source.rev + 1, sourceHash, source.title, now]
  const targetPostValues = [newIdValue, userId, existingTarget ? existingTarget.rev + 1 : 1, targetHash, newTitle, now]

  const statements: D1PreparedStatement[] = []
  statements.push(snapshotStatement(db, userId, source, now))
  if (existingTarget) statements.push(snapshotStatement(db, userId, existingTarget, now))

  const sourceGuard = existingTarget
    ? `${stateSql()} AND EXISTS (SELECT 1 FROM notes WHERE ${stateSql()})`
    : `${stateSql()} AND NOT EXISTS (SELECT 1 FROM notes WHERE id = ?) AND (? IS NULL OR EXISTS (
         SELECT 1 FROM folders WHERE id = ? AND user_id = ? AND deleted_at IS NULL))`
  const sourceGuardValues = existingTarget
    ? [...sourcePreValues, ...targetPreValues]
    : [...sourcePreValues, newIdValue, newFolderId, newFolderId, userId]
  const sourceUpdate = statements.push(
    db.prepare(
      `UPDATE notes SET content = ?, content_hash = ?, excerpt = ?, word_count = ?, char_count = ?, updated_at = ?, rev = rev + 1
        WHERE id = ? AND user_id = ? AND ${sourceGuard}`,
    ).bind(
      nextSourceContent, sourceHash, deriveExcerpt(nextSourceContent), sourceCounts.words, sourceCounts.chars, now,
      source.id, userId, ...sourceGuardValues,
    ),
  ) - 1

  let targetWrite: number
  if (existingTarget) {
    targetWrite = statements.push(
      db.prepare(
        `UPDATE notes SET content = ?, content_hash = ?, excerpt = ?, word_count = ?, char_count = ?, updated_at = ?, rev = rev + 1
          WHERE id = ? AND user_id = ? AND rev = ? AND content_hash = ? AND title = ? AND updated_at = ?
            AND deleted_at IS NULL AND is_encrypted = 0 AND ${postStateSql()}`,
      ).bind(
        targetContent, targetHash, deriveExcerpt(targetContent), targetCounts.words, targetCounts.chars, now,
        existingTarget.id, userId, existingTarget.rev, existingTarget.content_hash, existingTarget.title, existingTarget.updated_at,
        ...sourcePostValues,
      ),
    ) - 1
  } else {
    targetWrite = statements.push(
      db.prepare(
        `INSERT INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
           is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, 0, 0, ?, ?, ?, ?
          WHERE ${postStateSql()} AND NOT EXISTS (SELECT 1 FROM notes WHERE id = ?)`,
      ).bind(
        newIdValue, userId, newFolderId, newTitle, targetContent, deriveExcerpt(targetContent),
        targetCounts.words, targetCounts.chars, now, targetHash, now, now,
        ...sourcePostValues, newIdValue,
      ),
    ) - 1
  }

  statements.push(...buildNoteDerivedStatements({
    db, userId, noteId: source.id, title: source.title, content: nextSourceContent, ftsEnabled,
    expectedRev: source.rev + 1, expectedContentHash: sourceHash, expectedTitle: source.title, expectedUpdatedAt: now,
  }).statements)
  statements.push(...buildNoteDerivedStatements({
    db, userId, noteId: newIdValue, title: newTitle, content: targetContent, ftsEnabled,
    expectedRev: existingTarget ? existingTarget.rev + 1 : 1,
    expectedContentHash: targetHash, expectedTitle: newTitle, expectedUpdatedAt: now,
  }).statements)
  statements.push(
    noteIndexQueueStatement(db, userId, source.id, 'embed', now),
    noteIndexQueueStatement(db, userId, newIdValue, 'embed', now),
  )
  const sourceChange = statements.push(changeStatement(db, userId, source.id, now, postStateSql(), sourcePostValues)) - 1
  const targetChange = statements.push(changeStatement(db, userId, newIdValue, now, postStateSql(), targetPostValues)) - 1
  const sourceRead = statements.push(readbackStatement(db, userId, source.id)) - 1
  const targetRead = statements.push(readbackStatement(db, userId, newIdValue)) - 1

  const results = await db.batch(statements)
  if (!results[sourceUpdate]?.meta.changes || (existingTarget && !results[targetWrite]?.meta.changes)) {
    const current = await loadRow(db, userId, source.id)
    throw ApiError.conflict('This note was modified elsewhere', { server: current })
  }
  if (!existingTarget && !results[targetWrite]?.meta.changes) throw ApiError.conflict('Target note could not be created')
  const updatedSource = readbackRow(results[sourceRead])
  const updatedTarget = readbackRow(results[targetRead])
  if (!updatedSource || !updatedTarget) throw new ApiError(500, 'internal', 'Composer write did not complete')
  const seq = Math.max(changeSeqOf(results[sourceChange]) ?? 0, changeSeqOf(results[targetChange]) ?? 0) || undefined
  return { source: updatedSource, target: updatedTarget, changeSeq: seq, createdTarget: !existingTarget }
}

export async function mergeNotesIntoNew(
  db: D1Database,
  userId: string,
  ftsEnabled: boolean,
  input: MergeIntoNewInput,
): Promise<MergeIntoNewOutcome> {
  const { target, sources, keepSources, now } = input
  const merged = mergedContent(target, sources)
  if (!merged) return { row: target, changeSeq: undefined, merged: 0, keptSources: keepSources, tooLarge: true }
  const inputs = [target, ...sources]
  const newNoteId = newId()
  const title = truncateText(duplicateNoteTitle(target.title, LIMITS.titleMaxLength, 'Untitled note', ' (merged)'), LIMITS.titleMaxLength)
  const contentHash = await sha256Hex(merged.content)
  const counts = countText(merged.content)
  const allInputsGuard = inputs.map(() => `EXISTS (SELECT 1 FROM notes WHERE ${stateSql()})`).join(' AND ')
  const allInputValues = inputs.flatMap((row) => stateValues(row, userId))
  const postNewValues = [newNoteId, userId, 1, contentHash, title, now]
  const allIds = inputs.map((row) => row.id)
  const idPlaceholders = allIds.map(() => '?').join(', ')
  const allKeys = inputs.map((row) => normalizeLinkKey(row.title))
  const keyPlaceholders = allKeys.map(() => '?').join(', ')

  const statements: D1PreparedStatement[] = []
  const insert = statements.push(
    db.prepare(
      `INSERT INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
         is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, 0, 0, ?, ?, ?, ?
        WHERE ${allInputsGuard}
          AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id = ? AND user_id = ? AND deleted_at IS NULL))`,
    ).bind(
      newNoteId, userId, target.folder_id, title, merged.content, deriveExcerpt(merged.content),
      counts.words, counts.chars, now, contentHash, now, now,
      ...allInputValues, target.folder_id, target.folder_id, userId,
    ),
  ) - 1
  statements.push(...buildNoteDerivedStatements({
    db, userId, noteId: newNoteId, title, content: merged.content, ftsEnabled,
    expectedRev: 1, expectedContentHash: contentHash, expectedTitle: title, expectedUpdatedAt: now,
  }).statements)
  statements.push(noteIndexQueueStatement(db, userId, newNoteId, 'embed', now))
  const change = statements.push(changeStatement(db, userId, newNoteId, now, postStateSql(), postNewValues)) - 1
  statements.push(
    db.prepare(
      `DELETE FROM links
        WHERE user_id = ? AND (target_note_id IN (${idPlaceholders}) OR target_key IN (${keyPlaceholders}))
          AND EXISTS (SELECT 1 FROM links keep
            WHERE keep.user_id = links.user_id AND keep.source_note_id = links.source_note_id
              AND (keep.target_note_id IN (${idPlaceholders}) OR keep.target_key IN (${keyPlaceholders}))
              AND keep.rowid < links.rowid)
          AND ${postStateSql()} AND ${allInputsGuard}`,
    ).bind(userId, ...allIds, ...allKeys, ...allIds, ...allKeys, ...postNewValues, ...allInputValues),
    db.prepare(
      `UPDATE links SET target_note_id = ?, target_key = ?, target_title = ?
        WHERE user_id = ? AND (target_note_id IN (${idPlaceholders}) OR target_key IN (${keyPlaceholders}))
          AND ${postStateSql()} AND ${allInputsGuard}`,
    ).bind(
      newNoteId, normalizeLinkKey(title), title, userId,
      ...allIds, ...allKeys, ...postNewValues, ...allInputValues,
    ),
  )
  if (!keepSources) {
    const moveGuard = `${postStateSql()} AND ${allInputsGuard}`
    const moveValues = [...postNewValues, ...allInputValues]
    const guardedMove = (table: string, column: string) => db.prepare(
      `UPDATE ${table} SET ${column} = ? WHERE user_id = ? AND ${column} IN (${idPlaceholders}) AND ${moveGuard}`,
    ).bind(newNoteId, userId, ...allIds, ...moveValues)
    statements.push(
      guardedMove('attachments', 'note_id'),
      guardedMove('note_versions', 'note_id'),
      guardedMove('chat_artifacts', 'note_id'),
      guardedMove('chat_conversations', 'note_id'),
      guardedMove('chat_memories', 'note_id'),
      guardedMove('chat_runs', 'note_id'),
      db.prepare(`UPDATE blog_pages SET published_at = NULL WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${moveGuard}`)
        .bind(userId, ...allIds, ...moveValues),
      db.prepare(`UPDATE blog_posts SET status = 'withdrawn' WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${moveGuard}`)
        .bind(userId, ...allIds, ...moveValues),
      db.prepare(`UPDATE notes SET deleted_at = ?, updated_at = ?, rev = rev + 1
        WHERE user_id = ? AND deleted_at IS NULL AND id IN (${idPlaceholders}) AND ${moveGuard}`)
        .bind(now, now, userId, ...allIds, ...moveValues),
      db.prepare(`DELETE FROM note_properties WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${moveGuard}`)
        .bind(userId, ...allIds, ...moveValues),
      db.prepare(`DELETE FROM note_task_reminders WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${moveGuard}`)
        .bind(userId, ...allIds, ...moveValues),
      db.prepare(`DELETE FROM ai_note_embeddings WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${moveGuard}`)
        .bind(userId, ...allIds, ...moveValues),
      db.prepare(`DELETE FROM rewrite_queue WHERE user_id = ? AND source_id IN (${idPlaceholders}) AND ${moveGuard}`)
        .bind(userId, ...allIds, ...moveValues),
      ...trashPurgeStatements(db, userId, JSON.stringify(allIds), now, ftsEnabled),
    )
  }
  const read = statements.push(readbackStatement(db, userId, newNoteId)) - 1
  const results = await db.batch(statements)
  if (!results[insert]?.meta.changes) {
    throw ApiError.conflict('A merged note was modified elsewhere')
  }
  const row = readbackRow(results[read])
  if (!row) throw new ApiError(500, 'internal', 'Merge did not produce a note')
  return { row, changeSeq: changeSeqOf(results[change]), merged: inputs.length, keptSources: keepSources, tooLarge: false }
}