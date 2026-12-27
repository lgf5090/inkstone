/** MCP note duplication, versions, properties and graph exploration helpers. */
import { parseFrontMatter } from '@shared/markdown-utils'
import { stringify as stringifyYaml } from 'yaml'
import { ApiError } from '../lib/errors'
import { createMcpNote, editMcpNote, type McpWriteContext } from './writes'
import { assertPropertyValue, duplicateTitle, propertyMatches, requireOwnedNote } from './mcp-library-support'
import { FRONT_MATTER_SCAN_CHARS, FRONT_MATTER_SCAN_NOTES, INDEXED_PROPERTY_KEY_CHARS_MAX } from './mcp-library-types'
import type { LibraryContext } from './mcp-library-types'
export async function duplicateMcpNote(
  context: LibraryContext,
  input: { operationId: string; noteId: string },
) {
  const source = await context.env.DB.prepare(
    `SELECT title, content, folder_id FROM notes
      WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL AND is_encrypted = 0`,
  ).bind(input.noteId, context.userId).first<{
    title: string
    content: string
    folder_id: string | null
  }>()
  if (!source) throw ApiError.notFound('Note not found')
  return createMcpNote(context, {
    operationId: input.operationId,
    title: duplicateTitle(source.title),
    content: source.content,
    folderId: source.folder_id,
  })
}

export async function listMcpNoteVersions(
  db: D1Database,
  userId: string,
  noteId: string,
  limit = 20,
) {
  await requireOwnedNote(db, userId, noteId)
  const { results } = await db.prepare(
    `SELECT id, title, size, created_at FROM note_versions
      WHERE note_id = ?1 AND user_id = ?2
      ORDER BY created_at DESC, id DESC LIMIT ?3`,
  ).bind(noteId, userId, Math.max(1, Math.min(50, limit))).all<{
    id: string
    title: string
    size: number
    created_at: number
  }>()
  return {
    versions: results.map((row) => ({
      id: row.id,
      note_id: noteId,
      title: row.title,
      size: row.size,
      created_at: new Date(row.created_at).toISOString(),
    })),
  }
}

export async function readMcpNoteVersion(
  db: D1Database,
  userId: string,
  noteId: string,
  versionId: string,
) {
  const row = await db.prepare(
    `SELECT v.id, v.title, v.content, v.size, v.created_at
       FROM note_versions v JOIN notes n ON n.id = v.note_id
      WHERE v.id = ?1 AND v.note_id = ?2 AND v.user_id = ?3 AND n.user_id = ?3`,
  ).bind(versionId, noteId, userId).first<{
    id: string
    title: string
    content: string
    size: number
    created_at: number
  }>()
  if (!row) throw ApiError.notFound('Note version not found')
  return {
    id: row.id,
    note_id: noteId,
    title: row.title,
    content: row.content,
    size: row.size,
    created_at: new Date(row.created_at).toISOString(),
  }
}

export async function restoreMcpNoteVersion(
  context: LibraryContext,
  input: { operationId: string; noteId: string; versionId: string; expectedRev: number },
) {
  const version = await readMcpNoteVersion(
    context.env.DB,
    context.userId,
    input.noteId,
    input.versionId,
  )
  return editMcpNote(context, {
    operationId: input.operationId,
    noteId: input.noteId,
    expectedRev: input.expectedRev,
    operation: 'replace_all',
    text: version.content,
    title: version.title,
  })
}

export async function getMcpNoteProperties(db: D1Database, userId: string, noteId: string) {
  const row = await db.prepare(
    `SELECT title, content, rev FROM notes WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL AND is_encrypted = 0`,
  ).bind(noteId, userId).first<{ title: string; content: string; rev: number }>()
  if (!row) throw ApiError.notFound('Note not found')
  const parsed = parseFrontMatter(row.content)
  if (parsed.errors.length) throw ApiError.conflict('The note has invalid Front Matter', { errors: parsed.errors })
  return { note_id: noteId, title: row.title, rev: row.rev, properties: parsed.data }
}

export async function updateMcpNoteProperties(
  context: McpWriteContext,
  input: {
    operationId: string
    noteId: string
    expectedRev: number
    properties: Record<string, unknown>
    mode: 'merge' | 'replace'
  },
) {
  const row = await context.env.DB.prepare(
    `SELECT content FROM notes WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL AND is_encrypted = 0`,
  ).bind(input.noteId, context.userId).first<{ content: string }>()
  if (!row) throw ApiError.notFound('Note not found')
  const parsed = parseFrontMatter(row.content)
  if (parsed.errors.length) throw ApiError.conflict('The note has invalid Front Matter', { errors: parsed.errors })
  const properties = input.mode === 'replace' ? input.properties : { ...parsed.data, ...input.properties }
  for (const [key, value] of Object.entries(properties)) {
    if (!key.trim() || key.length > 120) throw ApiError.badRequest('Property names must be 1-120 characters')
    assertPropertyValue(value, 0)
  }
  const yaml = stringifyYaml(properties, { lineWidth: 0 }).trimEnd()
  if (new TextEncoder().encode(yaml).byteLength > 64 * 1024) {
    throw ApiError.tooLarge('Front Matter exceeds the 64 KiB limit')
  }
  const content = Object.keys(properties).length
    ? `---\n${yaml}\n---\n${parsed.body.replace(/^\n/, '')}`
    : parsed.body.replace(/^\n/, '')
  return editMcpNote(context, {
    operationId: input.operationId,
    noteId: input.noteId,
    expectedRev: input.expectedRev,
    operation: 'replace_all',
    text: content,
  })
}

export async function queryMcpNoteProperties(
  db: D1Database,
  userId: string,
  input: {
    conditions: Array<{ key: string; operator: 'exists' | 'equals' | 'contains'; value?: unknown }>
    limit?: number
  },
) {
  const propertyKeys = input.conditions.map((condition) =>
    condition.key.trim().slice(0, INDEXED_PROPERTY_KEY_CHARS_MAX).toLocaleLowerCase(),
  )
  // The key-leading lookup index is intentional: note_id equality otherwise makes the primary key
  // look cheaper, which turns a rare-key lookup into one seek per candidate.
  const propertyPrefilters = propertyKeys.map((_, index) => `EXISTS (
    SELECT 1 FROM note_properties AS property INDEXED BY idx_note_properties_lookup
    WHERE property.user_id = ?1
      AND property.note_id = candidates.id
      AND property.key_key = ?${index + 2}
  )`)
  const { results } = await db.prepare(
    // Materialize the original newest-500 Front Matter window before filtering so an older matching
    // note can never enter it. Only keys are checked here; propertyMatches remains authoritative.
    `WITH candidates AS MATERIALIZED (
      SELECT id, title, rev, updated_at FROM notes
      WHERE user_id = ?1 AND deleted_at IS NULL
        AND (substr(content, 1, 3) = '---' OR substr(content, 1, 4) = char(65279) || '---')
      ORDER BY updated_at DESC LIMIT ${FRONT_MATTER_SCAN_NOTES}
    )
    SELECT candidates.id, candidates.title, substr(note.content, 1, ${FRONT_MATTER_SCAN_CHARS}) AS content,
           candidates.rev, candidates.updated_at
    FROM candidates
    JOIN notes AS note ON note.id = candidates.id
    ${propertyPrefilters.length ? `WHERE ${propertyPrefilters.join('\n      AND ')}` : ''}
    ORDER BY candidates.updated_at DESC`,
  ).bind(userId, ...propertyKeys).all<{ id: string; title: string; content: string; rev: number; updated_at: number }>()
  const limit = Math.max(1, Math.min(50, input.limit ?? 20))
  const matches = []
  for (const note of results) {
    const parsed = parseFrontMatter(note.content)
    if (parsed.errors.length) continue
    const accepted = input.conditions.every((condition) => propertyMatches(parsed.data, condition))
    if (!accepted) continue
    matches.push({
      id: note.id,
      title: note.title,
      rev: note.rev,
      updated_at: new Date(note.updated_at).toISOString(),
      properties: parsed.data,
    })
    if (matches.length >= limit) break
  }
  return { results: matches, scanned: results.length, scan_limit: FRONT_MATTER_SCAN_NOTES }
}

export async function exploreMcpGraph(
  db: D1Database,
  userId: string,
  origin: string,
  rootId: string,
  depth = 2,
  maxNodes = 60,
) {
  await requireOwnedNote(db, userId, rootId)
  const cappedDepth = Math.max(1, Math.min(3, depth))
  const cappedNodes = Math.max(2, Math.min(100, maxNodes))
  const nodes = new Map<string, { id: string; title: string; excerpt: string }>()
  const edges = new Map<string, { source: string; target: string }>()
  let frontier = [rootId]
  for (let level = 0; level <= cappedDepth && frontier.length && nodes.size < cappedNodes; level++) {
    const next = new Set<string>()
    const idsJson = JSON.stringify(frontier)
    const statements: D1PreparedStatement[] = [
      db.prepare(
        `SELECT id, title, excerpt FROM notes
          WHERE user_id = ?2 AND deleted_at IS NULL
            AND id IN (SELECT value FROM json_each(?1))`,
      ).bind(idsJson, userId),
    ]
    if (level < cappedDepth) {
      statements.push(
        db.prepare(
          `SELECT source_note_id, target_note_id FROM links
            WHERE user_id = ?1 AND target_note_id IS NOT NULL
              AND (source_note_id IN (SELECT value FROM json_each(?2))
                OR target_note_id IN (SELECT value FROM json_each(?2)))
            LIMIT ?3`,
        ).bind(userId, idsJson, 100 * frontier.length),
      )
    }
    const [notesResult, linksResult] = await db.batch(statements)
    for (const note of (notesResult as D1Result<{ id: string; title: string; excerpt: string }>).results) {
      nodes.set(note.id, note)
    }
    const frontierSet = new Set(frontier)
    for (const edge of ((linksResult as D1Result<{ source_note_id: string; target_note_id: string }> | undefined)?.results ?? [])) {
      edges.set(`${edge.source_note_id}:${edge.target_note_id}`, {
        source: edge.source_note_id,
        target: edge.target_note_id,
      })
      const adjacent = frontierSet.has(edge.source_note_id) ? edge.target_note_id : edge.source_note_id
      if (!nodes.has(adjacent) && nodes.size + next.size < cappedNodes) next.add(adjacent)
    }
    frontier = [...next]
  }
  return {
    root_id: rootId,
    nodes: [...nodes.values()].map((node) => ({
      ...node,
      url: `${origin.replace(/\/$/, '')}/n/${encodeURIComponent(node.id)}`,
    })),
    edges: [...edges.values()].filter((edge) => nodes.has(edge.source) && nodes.has(edge.target)),
    truncated: frontier.length > 0 || nodes.size >= cappedNodes,
  }
}
