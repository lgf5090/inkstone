import { slugifyHeading } from '@shared/markdown-utils'
import { sliceText, truncateText } from '@shared/text-utils'
import type { Note } from '@shared/types'
import { drainFtsQueue } from '../db/fts'
import { NOTE_COLUMNS, NOTE_COLUMNS_FULL, toNote, toNoteSummary, type NoteRow } from '../db/rows'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { searchUserNotes } from '../search/service'
import {
  fuseByRrf,
  isAiSearchAvailable,
  isAiSearchEnabled,
  searchSemanticNotes,
  semanticSnippet,
  type SemanticSearchHit,
} from './ai-search'

const FETCH_MAX_CHARS = 80_000
const READ_DEFAULT_CHARS = 12_000
const READ_MAX_CHARS = 40_000
const SEARCH_CANDIDATES = 40
const HYBRID_CANDIDATES = 24

export type McpSearchMode = 'auto' | 'lexical' | 'semantic' | 'hybrid'

export interface McpSearchOptions {
  /** The reader's own semantic depth and floor, when the caller has settings to offer. */
  semanticTopK?: number
  semanticScoreFloor?: number
  query: string
  limit?: number
  tags?: string[]
  folder?: string
  starred?: boolean
  archived?: boolean
  mode?: McpSearchMode
}

export interface McpSearchHit {
  id: string
  title: string
  url: string
  snippet: string
  score: number
  rev: number
  updatedAt: number
  source: 'lexical' | 'semantic' | 'both'
}

/**
 * What the vector half of one search did, told apart as far as the reader.
 *
 * Asked for meaning, the index answers in three ways and they are three different sentences: it answered
 * with notes that clear its similarity bar (`matched`), it answered with none — a finished search whose
 * vault holds nothing close (`searched_no_match`) — or it refused to answer at all (`unanswered`). A fourth
 * state is that it was never asked (`not_requested`). Collapsing the two middle ones is the mistake this
 * field exists to prevent: "no note of yours is close" is a fact about the notes and the reader can act on
 * it, "this index cannot embed" is a fact about the deployment and they cannot.
 *
 * `unanswered` has three causes — no AI binding, the reader's own index switched off, a failed embedding
 * call — and they stay one state value, because what they share is the only thing the *state* is for:
 * nothing was embedded, so the hits below are keyword-only. Which of the three it was is the `notice`'s
 * job, because that is the sentence a reader can act on, and the three actions (ask the operator, open the
 * AI settings, wait and retry) do not overlap.
 */
export type McpSemanticStatus = 'not_requested' | 'matched' | 'searched_no_match' | 'unanswered'

/**
 * The page's own account of what produced `results`.
 *
 * `mode` names the half the returned hits came from, and nothing else — a page of keyword hits found by a
 * reader who asked for meaning is reported as `lexical` beside a note saying the index never answered,
 * while a meaning page that came back empty stays `semantic` because its emptiness *is* the answer the
 * reader asked for. `notice` then carries the same fact in words, present exactly when the page is
 * narrower than the request was.
 */
export interface McpSearchResponse {
  results: McpSearchHit[]
  mode: 'lexical' | 'semantic' | 'hybrid'
  semantic_status: McpSemanticStatus
  notice: string | null
}

/** The two notices are fixed sentences rather than derived text: each names one of the states above. */
const SEARCHED_NO_MATCH_NOTICE =
  'The AI meaning index was searched for this question and no note was close enough to count as a match. '
  + 'Nothing here was found by meaning; say so rather than reporting that the search failed.'

/**
 * One refusal sentence, with the cause that actually happened named inside it.
 *
 * The three causes used to be listed together in one sentence — "no AI binding, the reader switched the
 * index off, or the embedding call failed" — which told a reader that something was missing and nothing
 * about what to do. A sentence per cause is the same fact at the size the reader can act on.
 */
function unansweredNotice(cause: string): string {
  return `The AI meaning index could not be searched for this question — ${cause} — so the hits below are `
    + 'keyword matches only. Do not claim the notebook holds no matching note.'
}

/**
 * Why the meaning half refused, in words for the reader.
 *
 * `threw` separates the two shapes the refusal reaches this function in: the index answering `null` is it
 * declining to be asked at all, and a rejection is a call that was made and did not come back. The rest is
 * the same two questions the index itself asks before it embeds anything, read again here rather than
 * guessed at, so the sentence cannot say "no AI binding" to a deployment that has one. The final case is
 * the race between those two reads — the reader toggling the index between the refusal and this answer —
 * and gets its own wording instead of one of the three confident ones.
 *
 * This is deliberately a sentence and not a state: `semantic_status` stays `unanswered` for all of them,
 * because `tests/mcp-semantic-score-floor.test.ts` guards the line between *refused* and *searched, found
 * nothing*, and no cause may blur it.
 */
async function unansweredCause(env: Env, userId: string, threw: boolean): Promise<string> {
  if (threw) return 'the embedding call failed'
  if (!isAiSearchAvailable(env)) return 'this deployment has no AI binding'
  if (!await isAiSearchEnabled(env.DB, userId)) return 'the reader switched the note index off'
  return 'the note index stopped answering mid-read'
}

export interface NoteOutlineItem {
  level: number
  title: string
  slug: string
  line: number
}

export async function searchMcpNotes(
  env: Env,
  userId: string,
  origin: string,
  ftsEnabled: boolean,
  options: McpSearchOptions,
  executionCtx?: ExecutionContext,
): Promise<McpSearchResponse> {
  const limit = Math.max(1, Math.min(20, options.limit ?? 8))
  const mode = options.mode ?? 'auto'
  const lexicalQuery = composeLexicalQuery(options)
  if (ftsEnabled) {
    executionCtx?.waitUntil(drainFtsQueue(env.DB, userId, 50, true).catch((error) => {
      console.warn('[inkstone] Background FTS drain failed:', error instanceof Error ? error.message : error)
    }))
  }
  const wantsSemantic = mode === 'auto' || mode === 'hybrid' || mode === 'semantic'
  // The keyword half is read even for a `semantic` request, because it is what the reader is left with when
  // the index *refuses*: nothing was embedded, so nothing semantic could be claimed. An index that answered
  // with nothing is the other case, and the two are kept apart all the way down to the response below.
  // `threw` keeps the two ways the meaning half can be missing apart *inside* the refusal case, so the
  // sentence beside `unanswered` can name the one that happened.
  const [lexicalResult, semantic] = await Promise.all([
    searchUserNotes(env.DB, userId, lexicalQuery, SEARCH_CANDIDATES, ftsEnabled),
    wantsSemantic
      ? searchSemanticNotes(env, env.DB, userId, options.query, {
        tags: options.tags,
        folder: options.folder,
        starred: options.starred,
        archived: options.archived,
      }, options.semanticScoreFloor, options.semanticTopK).then((hits): SemanticOutcome => ({ hits, threw: false }))
        .catch((error): SemanticOutcome => {
          // Rate-limited, malformed response, or the binding vanishing mid-call: degrade to lexical, and
          // remember that this is a call that failed rather than an index that declined to answer.
          console.warn('[inkstone] Semantic search unavailable; using lexical:', error instanceof Error ? error.message : error)
          return { hits: null, threw: true }
        })
      : Promise.resolve({ hits: null, threw: false } satisfies SemanticOutcome),
  ])
  const lexicalHits: LexicalHit[] = lexicalResult.results.map((hit) => ({
    id: hit.note.id,
    title: hit.note.title,
    url: noteUrl(origin, hit.note.id),
    snippet: hit.snippet,
    score: hit.score,
    rev: hit.note.rev,
    updatedAt: hit.note.updatedAt,
    excerpt: hit.note.excerpt,
  }))
  if (!wantsSemantic) {
    return {
      results: lexicalPage(lexicalHits, limit),
      mode: 'lexical',
      semantic_status: 'not_requested',
      notice: null,
    }
  }
  if (!semantic.hits) {
    return {
      results: lexicalPage(lexicalHits, limit),
      mode: 'lexical',
      semantic_status: 'unanswered',
      notice: unansweredNotice(await unansweredCause(env, userId, semantic.threw)),
    }
  }
  if (!semantic.hits.length) {
    // A reader who asked only for meaning and got "none of your notes are close" is handed that answer, not
    // a keyword page wearing it: the empty list came out of the vector half, so the vector half is what the
    // mode has to say.
    if (mode === 'semantic') {
      return {
        results: [],
        mode: 'semantic',
        semantic_status: 'searched_no_match',
        notice: SEARCHED_NO_MATCH_NOTICE,
      }
    }
    return {
      results: lexicalPage(lexicalHits, limit),
      mode: 'lexical',
      semantic_status: 'searched_no_match',
      notice: SEARCHED_NO_MATCH_NOTICE,
    }
  }

  const semanticCandidates: SemanticHit[] = semantic.hits.slice(0, HYBRID_CANDIDATES).map((hit) => ({
    ...hit,
    url: noteUrl(origin, hit.id),
  }))
  if (mode === 'semantic') {
    return {
      results: semanticCandidates.slice(0, limit).map((hit) => ({
        id: hit.id,
        title: hit.title,
        url: hit.url,
        snippet: semanticSnippet(hit.excerpt),
        score: hit.score,
        rev: hit.rev,
        updatedAt: hit.updatedAt,
        source: 'semantic' as const,
      })),
      mode: 'semantic',
      semantic_status: 'matched',
      notice: null,
    }
  }
  const fused = fuseByRrf(lexicalHits, semanticCandidates)
  const results: McpSearchHit[] = fused.slice(0, limit).map(({ item, sources }) => {
    const lexicalHit = sources.has('lexical') && isLexicalHit(item) ? item : null
    const semanticHit = sources.has('semantic') && !isLexicalHit(item) ? item : null
    return {
      id: item.id,
      title: item.title,
      url: noteUrl(origin, item.id),
      snippet: lexicalHit?.snippet ?? (semanticHit ? semanticSnippet(semanticHit.excerpt) : ''),
      score: lexicalHit?.score ?? semanticHit?.score ?? item.score,
      rev: item.rev,
      updatedAt: item.updatedAt,
      source: sources.size > 1 ? 'both' : sources.has('semantic') ? 'semantic' : 'lexical',
    }
  })
  return {
    results,
    mode: lexicalHits.length ? 'hybrid' : 'semantic',
    semantic_status: 'matched',
    notice: null,
  }
}

function lexicalPage(hits: readonly LexicalHit[], limit: number): McpSearchHit[] {
  return hits.slice(0, limit).map((hit) => ({ ...hit, source: 'lexical' as const }))
}

/**
 * The meaning half's answer, keeping the two ways it can be missing apart.
 *
 * `hits: null` on its own says only "no vector page", which is true both of an index that declined to be
 * asked and of a call that went out and came back broken. The reader's next move differs — one is a setting
 * they hold, the other an outage they wait out — so the distinction is carried from the promise that made
 * it down to the sentence that reports it, instead of being rebuilt from a log line nobody reads.
 */
type SemanticOutcome = { hits: SemanticSearchHit[] | null; threw: boolean }

type LexicalHit = {
  id: string
  title: string
  url: string
  snippet: string
  score: number
  rev: number
  updatedAt: number
  excerpt: string
}

type SemanticHit = SemanticSearchHit & { url: string }

function isLexicalHit(hit: LexicalHit | SemanticHit): hit is LexicalHit {
  return 'snippet' in hit
}

export async function loadMcpNote(db: D1Database, userId: string, id: string): Promise<Note> {
  const noteId = normalizeNoteId(id)
  const row = await db.prepare(
    `SELECT ${NOTE_COLUMNS_FULL} FROM notes n
      WHERE n.id = ?1 AND n.user_id = ?2 AND n.deleted_at IS NULL AND n.is_encrypted = 0`,
  ).bind(noteId, userId).first<NoteRow>()
  if (!row) throw ApiError.notFound('Note not found')
  return toNote(row)
}

export async function fetchMcpNote(
  db: D1Database,
  userId: string,
  origin: string,
  id: string,
): Promise<{
  id: string
  title: string
  text: string
  url: string
  metadata: Record<string, unknown>
}> {
  const noteId = normalizeNoteId(id)
  const row = await db.prepare(
    `SELECT ${NOTE_COLUMNS}, substr(n.content, 1, ?3) AS content FROM notes n
      WHERE n.id = ?1 AND n.user_id = ?2 AND n.deleted_at IS NULL AND n.is_encrypted = 0`,
  ).bind(noteId, userId, FETCH_MAX_CHARS + 1).first<NoteRow>()
  if (!row) throw ApiError.notFound('Note not found')
  const note = toNote(row)
  const truncated = note.content.length > FETCH_MAX_CHARS
  const text = truncated
    ? `${sliceText(note.content, 0, FETCH_MAX_CHARS)}\n\n[Content truncated. Call read_note with note_id and cursor "${FETCH_MAX_CHARS}" to continue.]`
    : note.content
  return {
    id: note.id,
    title: note.title,
    text,
    url: noteUrl(origin, note.id),
    metadata: {
      rev: note.rev,
      updated_at: new Date(note.updatedAt).toISOString(),
      created_at: new Date(note.createdAt).toISOString(),
      tags: note.tags,
      folder_id: note.folderId,
      starred: note.isStarred,
      archived: note.isArchived,
      truncated,
      ...(truncated ? { next_cursor: String(FETCH_MAX_CHARS) } : {}),
    },
  }
}

export async function readMcpNote(
  db: D1Database,
  userId: string,
  origin: string,
  input: {
    noteId: string
    section?: string
    cursor?: string
    maxChars?: number
    startLine?: number
    endLine?: number
  },
): Promise<Record<string, unknown>> {
  const note = await loadMcpNote(db, userId, input.noteId)
  const outline = buildOutline(note.content)
  let start = parseCursor(input.cursor)
  let end = note.content.length
  let selectedSection: NoteOutlineItem | undefined

  if (input.section) {
    const wanted = input.section.trim().toLowerCase()
    const headingIndex = outline.findIndex((item) =>
      item.slug === wanted || item.title.toLowerCase() === wanted,
    )
    if (headingIndex < 0) throw ApiError.notFound(`Section not found: ${input.section}`)
    selectedSection = outline[headingIndex]
    const lines = lineOffsets(note.content)
    const sectionStart = lines[selectedSection.line - 1] ?? 0
    const next = outline.slice(headingIndex + 1).find((item) => item.level <= selectedSection!.level)
    end = next ? (lines[next.line - 1] ?? note.content.length) : note.content.length
    start = input.cursor ? clampInteger(start, sectionStart, end) : sectionStart
  } else if (input.startLine !== undefined || input.endLine !== undefined) {
    const lines = lineOffsets(note.content)
    const startLine = clampInteger(input.startLine ?? 1, 1, lines.length)
    const endLine = clampInteger(input.endLine ?? lines.length, startLine, lines.length)
    start = lines[startLine - 1] ?? 0
    end = lines[endLine] ?? note.content.length
  }

  const maxChars = clampInteger(input.maxChars ?? READ_DEFAULT_CHARS, 1_000, READ_MAX_CHARS)
  const pageEnd = Math.min(end, start + maxChars)
  return {
    note_id: note.id,
    title: note.title,
    url: noteUrl(origin, note.id),
    rev: note.rev,
    content: sliceText(note.content, start, pageEnd),
    start_offset: start,
    end_offset: pageEnd,
    total_chars: note.content.length,
    has_more: pageEnd < end,
    next_cursor: pageEnd < end ? String(pageEnd) : null,
    section: selectedSection ?? null,
    outline,
  }
}

export async function getMcpNoteContext(
  db: D1Database,
  userId: string,
  origin: string,
  noteId: string,
  limit = 20,
): Promise<Record<string, unknown>> {
  const note = await loadMcpNote(db, userId, noteId)
  const capped = Math.max(1, Math.min(30, limit))
  const { results: outgoing } = await db.prepare(
    `SELECT l.target_title AS referenced_title, n.id, n.title, n.excerpt, n.updated_at
       FROM links l LEFT JOIN notes n
         ON n.id = l.target_note_id AND n.user_id = ?1 AND n.deleted_at IS NULL
      WHERE l.user_id = ?1 AND l.source_note_id = ?2
      ORDER BY n.updated_at DESC, l.target_title COLLATE NOCASE ASC LIMIT ?3`,
  ).bind(userId, note.id, capped).all<{
    referenced_title: string
    id: string | null
    title: string | null
    excerpt: string | null
    updated_at: number | null
  }>()
  const { results: backlinks } = await db.prepare(
    `SELECT n.id, n.title, n.excerpt, n.updated_at
       FROM links l JOIN notes n ON n.id = l.source_note_id
      WHERE l.user_id = ?1 AND l.target_note_id = ?2
        AND n.user_id = ?1 AND n.deleted_at IS NULL
      ORDER BY n.updated_at DESC, n.id ASC LIMIT ?3`,
  ).bind(userId, note.id, capped).all<{
    id: string
    title: string
    excerpt: string
    updated_at: number
  }>()

  return {
    note: {
      id: note.id,
      title: note.title,
      url: noteUrl(origin, note.id),
      excerpt: note.excerpt,
      tags: note.tags,
      rev: note.rev,
      updated_at: new Date(note.updatedAt).toISOString(),
    },
    outline: buildOutline(note.content),
    outgoing: outgoing.map((row) => ({
      id: row.id,
      title: row.title ?? row.referenced_title,
      unresolved: !row.id,
      url: row.id ? noteUrl(origin, row.id) : null,
      excerpt: row.excerpt ?? '',
    })),
    backlinks: backlinks.map((row) => ({
      id: row.id,
      title: row.title,
      url: noteUrl(origin, row.id),
      excerpt: row.excerpt,
      updated_at: new Date(row.updated_at).toISOString(),
    })),
  }
}

export async function listMcpNotes(
  db: D1Database,
  userId: string,
  origin: string,
  input: {
    view?: 'all' | 'recent' | 'starred' | 'archived' | 'trash'
    limit?: number
    cursor?: string
  },
): Promise<Record<string, unknown>> {
  const view = input.view ?? 'recent'
  const limit = Math.max(1, Math.min(50, input.limit ?? 20))
  const cursor = parseListCursor(input.cursor)
  let where = 'n.user_id = ?1'
  if (view === 'trash') where += ' AND n.deleted_at IS NOT NULL'
  else {
    where += ' AND n.deleted_at IS NULL'
    if (view === 'archived') where += ' AND n.is_archived = 1'
    else where += ' AND n.is_archived = 0'
  }
  if (view === 'starred') where += ' AND n.is_starred = 1'
  const query = cursor.kind === 'key'
    ? db.prepare(
      `SELECT ${NOTE_COLUMNS} FROM notes n WHERE ${where}
        AND (n.updated_at < ?2 OR (n.updated_at = ?2 AND n.id > ?3))
        ORDER BY n.updated_at DESC, n.id ASC LIMIT ?4`,
    ).bind(userId, cursor.updatedAt, cursor.id, limit + 1)
    : db.prepare(
      `SELECT ${NOTE_COLUMNS} FROM notes n WHERE ${where}
        ORDER BY n.updated_at DESC, n.id ASC LIMIT ?2 OFFSET ?3`,
    ).bind(userId, limit + 1, cursor.offset)
  const { results } = await query.all<NoteRow>()
  const hasMore = results.length > limit
  const page = results.slice(0, limit)
  const last = page.at(-1)
  return {
    notes: page.map((row) => {
      const note = toNoteSummary(row)
      return {
        id: note.id,
        title: note.title,
        url: noteUrl(origin, note.id),
        excerpt: note.excerpt,
        tags: note.tags,
        rev: note.rev,
        starred: note.isStarred,
        archived: note.isArchived,
        deleted_at: note.deletedAt ? new Date(note.deletedAt).toISOString() : null,
        updated_at: new Date(note.updatedAt).toISOString(),
      }
    }),
    next_cursor: hasMore && last ? encodeListCursor(last.updated_at, last.id) : null,
  }
}

export async function listMcpFolders(db: D1Database, userId: string): Promise<Record<string, unknown>> {
  const { results } = await db.prepare(
    `SELECT f.id, f.parent_id, f.name, f.position,
            (SELECT COUNT(*) FROM notes n
              WHERE n.user_id = f.user_id AND n.folder_id = f.id AND n.deleted_at IS NULL) AS note_count
       FROM folders f WHERE f.user_id = ?1 AND f.deleted_at IS NULL
      ORDER BY f.position ASC, f.name COLLATE NOCASE ASC`,
  ).bind(userId).all<{
    id: string
    parent_id: string | null
    name: string
    position: number
    note_count: number
  }>()
  const byId = new Map(results.map((folder) => [folder.id, folder]))
  const pathFor = (folder: (typeof results)[number]): string => {
    const names = [folder.name]
    const seen = new Set([folder.id])
    let parent = folder.parent_id ? byId.get(folder.parent_id) : undefined
    while (parent && !seen.has(parent.id) && names.length < 12) {
      seen.add(parent.id)
      names.unshift(parent.name)
      parent = parent.parent_id ? byId.get(parent.parent_id) : undefined
    }
    return names.join(' / ')
  }
  return {
    folders: results.map((folder) => ({
      id: folder.id,
      parent_id: folder.parent_id,
      name: folder.name,
      path: pathFor(folder),
      note_count: folder.note_count,
    })),
  }
}

export async function listMcpTags(db: D1Database, userId: string, limit = 100): Promise<Record<string, unknown>> {
  const { results } = await db.prepare(
    `SELECT t.id, t.name, t.color, COUNT(n.id) AS note_count
       FROM tags t LEFT JOIN note_tags nt ON nt.tag_id = t.id
       LEFT JOIN notes n ON n.id = nt.note_id AND n.user_id = t.user_id AND n.deleted_at IS NULL AND n.is_encrypted = 0
      WHERE t.user_id = ?1
      GROUP BY t.id, t.name, t.color
      ORDER BY note_count DESC, t.name COLLATE NOCASE ASC LIMIT ?2`,
  ).bind(userId, Math.max(1, Math.min(200, limit))).all<{
    id: string
    name: string
    color: string | null
    note_count: number
  }>()
  return { tags: results }
}

export function buildOutline(content: string): NoteOutlineItem[] {
  const lines = content.split(/\r?\n/)
  const outline: NoteOutlineItem[] = []
  const slugs = new Map<string, number>()
  let fence = ''
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const marker = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker[0]!
      else if (marker[0] === fence) fence = ''
      continue
    }
    if (fence) continue
    const match = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line)
    if (!match) continue
    const title = match[2]!.trim()
    const base = slugifyHeading(title)
    const seen = slugs.get(base) ?? 0
    slugs.set(base, seen + 1)
    outline.push({
      level: match[1]!.length,
      title,
      slug: seen ? `${base}-${seen}` : base,
      line: index + 1,
    })
    if (outline.length >= 200) break
  }
  return outline
}

function composeLexicalQuery(options: McpSearchOptions): string {
  const parts = [options.query.trim()]
  for (const tag of options.tags ?? []) parts.push(`tag:"${escapeQuote(tag)}"`)
  if (options.folder) parts.push(`folder:"${escapeQuote(options.folder)}"`)
  if (options.starred === true) parts.push('is:starred')
  if (options.archived === true) parts.push('is:archived')
  else if (options.archived === false) parts.push('is:unarchived')
  return parts.filter(Boolean).join(' ')
}

function noteUrl(origin: string, noteId: string): string {
  return `${origin.replace(/\/$/, '')}/n/${encodeURIComponent(noteId)}`
}

function normalizeNoteId(id: string): string {
  return id.startsWith('note:') ? id.slice(5) : id.split('#', 1)[0]!
}

function parseCursor(value: string | undefined): number {
  if (!value) return 0
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw ApiError.badRequest('Invalid cursor')
  return parsed
}

type ListCursor =
  | { kind: 'offset'; offset: number }
  | { kind: 'key'; updatedAt: number; id: string }

function parseListCursor(value: string | undefined): ListCursor {
  if (!value) return { kind: 'offset', offset: 0 }
  if (!value.startsWith('k1.')) return { kind: 'offset', offset: parseCursor(value) }
  const separator = value.indexOf('.', 3)
  const encodedTime = separator >= 0 ? value.slice(3, separator) : ''
  const updatedAt = /^[0-9a-z]+$/.test(encodedTime) ? Number.parseInt(encodedTime, 36) : Number.NaN
  const id = separator >= 0 ? decodeURIComponentSafe(value.slice(separator + 1)) : ''
  if (!Number.isSafeInteger(updatedAt) || updatedAt < 0 || !isValidId(id)) {
    throw ApiError.badRequest('Invalid cursor')
  }
  return { kind: 'key', updatedAt, id }
}

function encodeListCursor(updatedAt: number, id: string): string {
  return `k1.${updatedAt.toString(36)}.${encodeURIComponent(id)}`
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    throw ApiError.badRequest('Invalid cursor')
  }
}

function lineOffsets(content: string): number[] {
  const offsets = [0]
  for (let index = 0; index < content.length; index++) {
    if (content[index] === '\n') offsets.push(index + 1)
  }
  return offsets
}

function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

function escapeQuote(value: string): string {
  return truncateText(value.replace(/"/g, ''), 120)
}
