import { Hono } from 'hono'

import { LIMITS } from '@shared/constants'
import { parseNoteLockNote } from '@shared/crypto'
import { summarizeNoteText, frontMatterTitleOf, deriveTitle, normalizeLinkKey } from '@shared/markdown-utils'
import { utf8ByteLength } from '@shared/text-utils'
import type { CreateNoteBody, ListNotesResponse, PatchNoteBody, SortKey, SortOrder, ViewKind } from '@shared/types'
import type { AppBindings } from '../env'
import { toNote, toNoteSummary, type NoteRow } from '../db/rows'
import { assertNoteQuota } from '../db/quota'
import { pruneOrphanTags } from '../db/writes'
import { rewriteInboundWikiLinks, type NotePatchColumns } from '../notes/store'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { broadcastCursor, scheduleFtsDrain } from '../lib/notify'
import { assertContentSize, clampInt, JSON_BODY_LIMITS, readJson, readOptionalJson } from '../lib/request'
import { requireAuth } from '../middleware/auth'
import { scheduleAiDrainForNote } from '../mcp/ai-search'

import { loadNoteTitleSyncSettings, syncedContentForTitle, syncedTitleAfterContentChange } from '../notes/note-title-sync'
import { consumeNoteWriteBudget, type NoteWriteBucket } from '../notes/note-rate-limit'
import { extractNoteRoute } from './notes-composer'
import { notesBookmarksRoutes } from './notes-bookmarks'
import { notesLifecycleRoutes } from './notes-lifecycle-routes'
import { notesLinkRoutes } from './notes-link-routes'
import { notesVersionRoutes } from './notes-version-routes'
import { notesViewsRoutes } from './notes-views'
import { notesWebhookRoutes } from './notes-webhook-routes'
import { encodeNotesListCursor, loadNote, parseNotesListCursor, resolveFolderId, resolveNoteTitle, store, syncBlogForNote } from './notes-route-support'
export { encodeNotesListCursor, parseNotesListCursor, resolveNoteTitle, restoredVersionTitle } from './notes-route-support'

/**
 * The link and trash panels' shared SQL helpers, kept addressable from this module because
 * `lib/rewrite-drain.ts` and the backlink tests reach them through the notes route.
 */
export const notesRoutes = new Hono<AppBindings>()

notesRoutes.use('*', requireAuth)

notesRoutes.use('*', async (c, next) => {
  const method = c.req.method
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next()
  const path = c.req.path
  const bucket: NoteWriteBucket = path.endsWith('/trash/empty')
    ? 'trash-empty'
    : /\/webhooks(?:\/|$)/.test(path)
      ? 'webhook'
      : 'write'
  await consumeNoteWriteBudget(c.env.DB, c.get('userId'), bucket)
  return next()
})

notesRoutes.route('/', notesBookmarksRoutes)
notesRoutes.route('/', notesViewsRoutes)
notesRoutes.route('/', notesWebhookRoutes)
notesRoutes.route('/', notesVersionRoutes)
notesRoutes.route('/', notesLinkRoutes)
notesRoutes.route('/', notesLifecycleRoutes)

const SNAPSHOT_DIFF_THRESHOLD = 400

const NOTE_VIEWS = new Set<ViewKind>(['all', 'recent', 'starred', 'pinned', 'unfiled', 'untagged', 'archived', 'trash', 'folder', 'tag'])
const NOTE_SORTS = new Set<SortKey>(['updated', 'created', 'title'])
/** Ids per dependent-table delete when emptying the trash. */
const TRASH_EMPTY_BATCH = 500
/** Bounded work per empty-trash request so a huge trash cannot exhaust a Worker's statement budget. */
const TRASH_EMPTY_DEFAULT_BATCHES = 4
const TRASH_EMPTY_MAX_BATCHES = 10

notesRoutes.get('/', async (c) => {
  const requestedView = c.req.query('view') as ViewKind | undefined
  const requestedSort = c.req.query('sort') as SortKey | undefined
  const view = requestedView && NOTE_VIEWS.has(requestedView) ? requestedView : 'all'
  const sort = requestedSort && NOTE_SORTS.has(requestedSort) ? requestedSort : 'updated'
  const order: SortOrder = c.req.query('order') === 'asc' ? 'asc' : 'desc'
  const limit = clampInt(c.req.query('limit'), 1, 1000, 500)
  const cursor = parseNotesListCursor(c.req.query('cursor'), view, sort, order)

  const folderId = view === 'folder' ? c.req.query('folderId') : undefined
  if (view === 'folder' && !folderId) throw ApiError.badRequest('Missing folderId')

  const excludeTags = [...new Set(new URL(c.req.url).searchParams.getAll('excludeTag'))]
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, LIMITS.tagFilterMax)

  let tags: string[] | undefined
  if (view === 'tag') {
    tags = [...new Set(new URL(c.req.url).searchParams.getAll('tag'))]
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, LIMITS.tagFilterMax)
    if (!tags.length) throw ApiError.badRequest('Missing tag')
  }

  // The store returns one row past the page so the route can decide `nextCursor` from the row it
  // would have dropped, and keeps the total only when a fresh count was worth the scan.
  const { rows, total } = await store(c).list({ view, sort, order, limit, cursor, folderId, tags, excludeTags })

  const pageRows = rows.slice(0, limit)
  const notes = pageRows.map(toNoteSummary)
  const body: ListNotesResponse = {
    notes,
    total,
    nextCursor: rows.length > limit && pageRows.length
      ? encodeNotesListCursor(pageRows[pageRows.length - 1]!, view, sort, order)
      : null,
  }
  return c.json(body)
})

notesRoutes.post('/trash/empty', async (c) => {
  const userId = c.get('userId')
  const s = store(c)
  const body = await readOptionalJson<{ maxBatches?: unknown; cutoff?: unknown; cursor?: unknown }>(c, JSON_BODY_LIMITS.small, {})
  if (body.maxBatches !== undefined && (typeof body.maxBatches !== 'number' || !Number.isFinite(body.maxBatches))) {
    throw ApiError.badRequest('maxBatches must be a number')
  }
  if (body.cutoff !== undefined && (typeof body.cutoff !== 'number' || !Number.isFinite(body.cutoff) || body.cutoff <= 0)) {
    throw ApiError.badRequest('cutoff must be a positive timestamp')
  }
  if (body.cursor !== undefined && (typeof body.cursor !== 'string' || body.cursor.length > 64 || (body.cursor !== '' && !/^[A-Za-z0-9._:-]+$/.test(body.cursor)))) {
    throw ApiError.badRequest('cursor is not valid')
  }
  const maxBatches = body.maxBatches === undefined
    ? TRASH_EMPTY_DEFAULT_BATCHES
    : Math.min(TRASH_EMPTY_MAX_BATCHES, Math.max(1, Math.trunc(body.maxBatches as number)))
  // Freeze the empty-trash scope on the first request: a note deleted after this cutoff stays in
  // the trash even if it lands while the client is still paging through earlier batches.
  const cutoff = body.cutoff === undefined ? Date.now() : Math.trunc(body.cutoff as number)
  let purged = 0
  let deletionCursor: number | undefined
  const purgedIds: string[] = []

  // One statement per dependent table, over 500 ids at a time. The old shape inlined the same
  // unbounded `SELECT id FROM notes WHERE deleted_at IS NOT NULL` into 8 statements, so a 20k
  // note trash walked 8×20k rows inside a single D1 request and hit its CPU ceiling. Each request
  // also caps the number of batches and reports whether more trash remains, so the client can
  // come back for the rest instead of one Worker call running out of budget halfway through.
  let cursor = typeof body.cursor === 'string' ? body.cursor : ''
  let batches = 0
  let exhausted = false
  for (; batches < maxBatches; batches++) {
    const ids = await s.trashedNoteIdsAfter(cursor, TRASH_EMPTY_BATCH, cutoff)
    if (!ids.length) { exhausted = true; break }
    cursor = ids[ids.length - 1]!
    const batchResults = await s.purgeTrashed(ids, Date.now())
    const confirmed = (batchResults.at(-2)?.results ?? []) as Array<{ id?: unknown }>
    for (const row of confirmed) {
      if (typeof row.id === 'string') purgedIds.push(row.id)
    }
    purged += batchResults.at(-1)?.meta.changes ?? 0
    if (ids.length < TRASH_EMPTY_BATCH) { exhausted = true; break }
  }
  const hasMore = !exhausted && cursor !== '' && (await s.trashedNoteIdsAfter(cursor, 1, cutoff)).length > 0
  const remaining = await s.trashedNoteCountUpTo(cutoff)
  if (purged) {
    deletionCursor = await s.latestChangeSeq()
    scheduleFtsDrain(c)
  }
  await pruneOrphanTags(c.env.DB, userId)
  await broadcastCursor(c, deletionCursor)
  return c.json({ purged, purgedIds, hasMore, cursor: hasMore ? cursor : null, cutoff, remaining })
})

notesRoutes.get('/property-table', async (c) => {
  const cursor = (c.req.query('cursor') ?? '').trim()
  const sortKey = (c.req.query('sort') ?? '').trim().slice(0, 80)
  const sortDir = c.req.query('dir') === 'desc' ? 'desc' : 'asc'
  if (cursor && !sortKey && !isValidId(cursor)) throw ApiError.badRequest('cursor must be a valid note id')
  const query = (c.req.query('q') ?? '').trim().slice(0, 200)
  const limit = clampInt(c.req.query('limit'), 20, 100, 50)
  const sort = sortKey ? { key: sortKey, dir: sortDir as 'asc' | 'desc' } : undefined
  return c.json(await store(c).propertyTablePage(cursor, limit, query, sort))
})

notesRoutes.get('/:id', async (c) => {
  return c.json(await loadNote(store(c), c.req.param('id')))
})

notesRoutes.post('/extract', extractNoteRoute)

notesRoutes.post('/', async (c) => {
  const userId = c.get('userId')
  const body = await readJson<CreateNoteBody>(c, JSON_BODY_LIMITS.note)

  if (body.content !== undefined && typeof body.content !== 'string') {
    throw ApiError.badRequest('content must be a string')
  }
  if (body.title !== undefined && typeof body.title !== 'string') {
    throw ApiError.badRequest('title must be a string')
  }
  if (body.folderId !== undefined && body.folderId !== null && typeof body.folderId !== 'string') {
    throw ApiError.badRequest('folderId must be a string or null')
  }
  if (body.isStarred !== undefined && typeof body.isStarred !== 'boolean') {
    throw ApiError.badRequest('isStarred must be a boolean')
  }
  if (body.isPinned !== undefined && typeof body.isPinned !== 'boolean') {
    throw ApiError.badRequest('isPinned must be a boolean')
  }
  if (body.id !== undefined && !isValidId(body.id)) {
    throw ApiError.badRequest('id must be a valid note id')
  }
  let content = typeof body.content === 'string' ? body.content : ''
  const now = Date.now()
  const title = resolveNoteTitle(body.title ?? (frontMatterTitleOf(content) || deriveTitle(content, '')))
  if (title && content.startsWith('---')) {
    const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
    content = syncedContentForTitle(content, title, settings) ?? content
  }
  assertContentSize(content)

  const id = body.id ?? newId()
  if (body.id) {
    // A client-supplied id makes the create idempotent: the account's own note answers with 200,
    // another account's with 409, and only an unclaimed id is inserted.
    const s = store(c)
    const existing = await s.noteRow(id)
    if (existing) return c.json(toNote(existing))
    if (await s.idTakenByAnyone(id)) throw ApiError.conflict('This note id is already in use')
  }
  const { excerpt, words, chars } = summarizeNoteText(content)
  // The quota read rides along with hashing instead of adding a serial round trip.
  const [hash] = await Promise.all([sha256Hex(content), assertNoteQuota(c.env.DB, userId)])
  const folderId = await resolveFolderId(c, body.folderId ?? null)

  const { row, changeSeq, created } = await store(c).create({
    id,
    folderId,
    title,
    content,
    excerpt,
    words,
    chars,
    isStarred: Boolean(body.isStarred),
    isPinned: Boolean(body.isPinned),
    contentHash: hash,
    now,
  })
  if (!row) throw ApiError.conflict('This note id is already in use')
  await broadcastCursor(c, changeSeq)
  if (created) {
    scheduleFtsDrain(c)
    scheduleAiDrainForNote(c, userId)
  }
  const note = toNote(row)
  await syncBlogForNote(c, row)
  return c.json(note, created ? 201 : 200)
})

notesRoutes.patch('/:id', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  const { ftsEnabled } = c.get('database')
  const body = await readJson<PatchNoteBody>(c, JSON_BODY_LIMITS.note)

  const s = store(c)
  // A patch that touches neither body nor title nor lock state only moves metadata columns; it
  // never needs the note body, so it reads a body-less row and answers with the summary shape.
  const metadataOnly = body.content === undefined && body.title === undefined && body.isEncrypted === undefined
  const wantsFull = c.req.query('full') === '1' || c.req.header('X-Note-Response') === 'full'
  const respond = async (next: NoteRow) =>
    c.json(metadataOnly && !wantsFull ? toNoteSummary(next) : metadataOnly ? await loadNote(s, id) : toNote(next))
  const row = metadataOnly ? await s.noteMetaRow(id) : await s.noteRow(id)
  if (!row) {
    throw ApiError.notFound('Note not found', { deletionCursor: await s.latestDeletionSeq(id) })
  }
  if (row.deleted_at !== null) {
    throw ApiError.notFound('The note does not exist or is in the trash', { deletionCursor: await s.latestDeletionSeq(id) })
  }

  if (!Number.isInteger(body.rev) || body.rev < 1) {
    throw ApiError.badRequest('rev must be a positive integer')
  }
  if (body.rev !== row.rev) {
    // A metadata patch carries no body, so the client only needs the newer revision and summary to
    // retry. Clients ask for that with `conflictBody=summary`; anything carrying a body still gets
    // the full server copy because the conflict flow saves it as a side-by-side copy.
    const summaryOnly = c.req.query('conflictBody') === 'summary' && body.content === undefined
    // A body-less read cannot supply the full copy a legacy conflict flow asks for, so that branch
    // pays one full read; the summary branch (what current clients request) stays body-less.
    const server = summaryOnly ? toNoteSummary(row) : metadataOnly ? await loadNote(s, id) : toNote(row)
    throw ApiError.conflict('This note was modified elsewhere', { server })
  }
  if (body.content !== undefined && typeof body.content !== 'string') {
    throw ApiError.badRequest('content must be a string')
  }
  if (body.title !== undefined && typeof body.title !== 'string') {
    throw ApiError.badRequest('title must be a string')
  }
  if (body.folderId !== undefined && body.folderId !== null && typeof body.folderId !== 'string') {
    throw ApiError.badRequest('folderId must be a string or null')
  }
  for (const [key, value] of [
    ['isPinned', body.isPinned],
    ['isStarred', body.isStarred],
    ['isArchived', body.isArchived],
    ['isEncrypted', body.isEncrypted],
    ['quiet', body.quiet],
    ['preserveVersion', body.preserveVersion],
  ] as const) {
    if (value !== undefined && typeof value !== 'boolean') {
      throw ApiError.badRequest(`${key} must be a boolean`)
    }
  }

  // A lock (or the client opening one) always ships both fields: half a note cannot be encrypted,
  // and a body left behind in plaintext is exactly the leak this feature exists to prevent.
  const sealing = body.isEncrypted === true
  const opening = body.isEncrypted === false
  if ((sealing || opening) && (typeof body.title !== 'string' || typeof body.content !== 'string')) {
    throw ApiError.badRequest('A lock change must carry both title and content')
  }
  if (sealing) {
    // The envelope adds base64 and authentication-tag overhead, so the plaintext ceiling no longer describes it.
    if (utf8ByteLength(body.content!) > LIMITS.contentMaxBytes || utf8ByteLength(body.title!) > LIMITS.noteLockTitleMaxBytes) {
      throw ApiError.tooLarge('Encrypted note content or title exceeds the limit')
    }
    try {
      parseNoteLockNote({ title: body.title!, content: body.content! })
    } catch {
      throw ApiError.badRequest('A lock must carry matching, valid sealed envelopes')
    }
  }
  if (opening) assertContentSize(body.content!)
  if (row.is_encrypted === 1 && !sealing && !opening && (body.title !== undefined || body.content !== undefined)) {
    // Metadata edits (pin, star, archive, folder) stay allowed; text edits do not, because the
    // server cannot re-seal what it cannot read. The client has to unlock first.
    throw ApiError.conflict('This note is locked; unlock it before editing its text', { server: toNote(row) })
  }

  const now = Math.max(Date.now(), row.updated_at + 1)
  const columns: NotePatchColumns = {}
  let contentChanged = false
  let titleChanged = false
  let newTitle = row.title
  let newContent = row.content
  let newHash = row.content_hash
  if (sealing || opening) {
    const nextTitle = sealing ? body.title! : resolveNoteTitle(body.title, '')
    const nextContent = body.content!
    const hash = await sha256Hex(nextContent)
    if (nextTitle !== row.title || nextContent !== row.content || (row.is_encrypted === 1) !== sealing) {
      contentChanged = nextContent !== row.content
      titleChanged = nextTitle !== row.title
      newTitle = nextTitle
      newContent = nextContent
      newHash = hash
      columns.title = nextTitle
      columns.content = nextContent
      columns.content_hash = hash
      // A sealed title is ciphertext, not a name to link to or match by title key.
      columns.title_key = sealing ? '' : normalizeLinkKey(nextTitle)
      columns.is_encrypted = sealing ? 1 : 0
      if (sealing) {
        columns.excerpt = ''
        columns.word_count = 0
        columns.char_count = 0
      } else {
        const { excerpt, words, chars } = summarizeNoteText(nextContent)
        columns.excerpt = excerpt
        columns.word_count = words
        columns.char_count = chars
      }
    }
  } else if (!metadataOnly) {
    let resolvedTitle = resolveNoteTitle(body.title, row.title)
    const settings = await loadNoteTitleSyncSettings(c.env.DB, userId)
    let candidateContent = row.content
    let candidateHash = row.content_hash
    let textChanged = false
    if (typeof body.content === 'string' && body.content !== row.content) {
      assertContentSize(body.content)
      candidateContent = body.content
      candidateHash = await sha256Hex(body.content)
      textChanged = candidateHash !== row.content_hash
    }
    if (textChanged && body.title === undefined) {
      const declared = syncedTitleAfterContentChange(row.content, candidateContent, settings)
      if (declared !== null) resolvedTitle = resolveNoteTitle(declared)
    }
    if (resolvedTitle !== row.title) {
      const synced = syncedContentForTitle(candidateContent, resolvedTitle, settings)
      if (synced !== null && synced !== candidateContent) {
        candidateContent = synced
        candidateHash = await sha256Hex(synced)
        textChanged = candidateHash !== row.content_hash
      }
    }
    if (textChanged) {
      contentChanged = true
      newHash = candidateHash
      newContent = candidateContent
      const { excerpt, words, chars } = summarizeNoteText(candidateContent)
      columns.content = candidateContent
      columns.content_hash = candidateHash
      columns.excerpt = excerpt
      columns.word_count = words
      columns.char_count = chars
    }
    if (resolvedTitle !== row.title) {
      newTitle = resolvedTitle
      titleChanged = true
      columns.title = newTitle
      columns.title_key = normalizeLinkKey(newTitle)
    }
  }

  if (body.folderId !== undefined && body.folderId !== row.folder_id) {
    columns.folder_id = await resolveFolderId(c, body.folderId)
  }
  if (typeof body.isPinned === 'boolean' && Number(body.isPinned) !== row.is_pinned) columns.is_pinned = body.isPinned ? 1 : 0
  if (typeof body.isStarred === 'boolean' && Number(body.isStarred) !== row.is_starred) columns.is_starred = body.isStarred ? 1 : 0
  if (typeof body.isArchived === 'boolean' && Number(body.isArchived) !== row.is_archived) columns.is_archived = body.isArchived ? 1 : 0

  if (!Object.keys(columns).length) return respond(row)

  const nextRev = row.rev + 1
  const patch = await s.patch({
    current: row,
    expectedRev: body.rev,
    columns,
    title: newTitle,
    content: newContent,
    contentHash: newHash,
    now,
    contentChanged,
    titleChanged,
    // Sealed text is not a source for tags, links or indexes; opening it resumes the ordinary
    // derivation so search and the assistant can see it again.
    derive: row.deleted_at === null && !sealing && (contentChanged || titleChanged),
    indexable: !sealing,
    sealing,
    // Sealing must not keep the old plaintext body as a version, and opening has nothing to snapshot.
    snapshot: !sealing && !opening && contentChanged && !body.quiet && row.content
      ? {
          preserve: Boolean(body.preserveVersion),
          bigChange: Math.abs(newContent.length - row.content.length) >= SNAPSHOT_DIFF_THRESHOLD,
        }
      : null,
  })
  if (!patch.applied) {
    const current = await loadNote(s, id)
    throw ApiError.conflict('This note was modified elsewhere', { server: current })
  }
  if (sealing) {
    await broadcastCursor(c, patch.changeSeq)
    return c.json(toNote(patch.next))
  }
  let rewroteInbound = false
  if (titleChanged && row.is_encrypted === 0) {
    const oldTitleTaken = patch.ambiguous && await s.hasOtherNoteWithTitle(row.title, id)
    if (!oldTitleTaken) {
      const rewrite = await rewriteInboundWikiLinks(
        c.env.DB,
        userId,
        id,
        row.title,
        newTitle,
        ftsEnabled,
      )
      if (rewrite.skipped) {
        console.warn(`Could not update ${rewrite.skipped} wiki-link source notes after renaming note ${id}`)
      }
      if (rewrite.deferred) {
        console.info(`Deferred ${rewrite.deferred} wiki-link source note rewrites for note ${id} to the background queue`)
      }
      rewroteInbound = rewrite.rewritten > 0
    } else {
      await s.retargetAmbiguousLinks({
        noteId: id,
        previousTitle: row.title,
        title: newTitle,
        nextRev,
        now,
      })
    }
  }
  await broadcastCursor(c, rewroteInbound ? undefined : patch.changeSeq)
  if (contentChanged || titleChanged) {
    scheduleFtsDrain(c)
    scheduleAiDrainForNote(c, userId)
    await syncBlogForNote(c, patch.next)
  }
  return respond(patch.next)
})
